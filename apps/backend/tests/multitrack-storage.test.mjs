import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {CaptureStore} from '../multitrack/store.js';
import {readRange,wavHeader,wavBytes,readChunk} from '../multitrack/sourceReader.js';
import {clockWindow} from '../multitrack/clockWindow.js';
import {archiveTrack} from '../multitrack/archive.js';
import {StreamingWorker} from '../multitrack/streaming.js';

function fixture(t,options={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mia-storage-test-')),id=randomUUID(),user='owner@fixture.test';
  const store=new CaptureStore(root,{segmentSeconds:1,...options});
  const state=store.configure(id,user,[user]);state.primaryCapture=true;store.save(state);
  const track=store.start(id,user,'s',{turn_id:randomUUID(),sample_rate:8000,channels:2,consent:true,
    format:'f32le-interleaved',source_settings:{fixture:true}});
  const dir=store.dir(id),tid=track.track_id;
  const pcm=seq=>{const b=Buffer.alloc(3200*8);for(let n=0;n<b.length;n+=4)b.writeFloatLE(((n/4+7*seq)%1000)/1000,n);return b;};
  const put=(seq,extra={})=>store.persistChunk(id,tid,user,'s',{sequence:seq,first_sample:seq*3200,graph_frame:512+seq*3200,pcm:pcm(seq),...extra},()=>{});
  const end=async n=>{await store.releaseWriter(tid);store.close(id,tid,user,'s',{final_sample:n*3200,final_sequence:n});store.end(id,user);store.finalize(id);state.job.status='COMPLETE';store.save(state);};
  t.after(async()=>{await store.closeWriters();store.closeIndexes();fs.rmSync(root,{recursive:true,force:true});});
  return {root,store,id,user,tid,track,dir,pcm,put,end,state};
}

test('seek, clocks, virtual WAV and retry preserve bytes and provenance through rotations',async t=>{
  const {store,track,tid,id,dir,pcm,put,end}=fixture(t);
  const expected=Buffer.concat(Array.from({length:7},(_,i)=>pcm(i)));
  for(let n=0;n<7;n++)await put(n);
  assert.ok((await put(3)).duplicate);
  await assert.rejects(put(3,{pcm:pcm(4)}),/Conflicting/);
  await assert.rejects(put(7,{graph_frame:123456}),/discontinuity/);
  assert.equal(store.chunkIndex(track).next,7);
  assert.equal(track.chunks.get(2).graph_frame,6912);
  for(const [start,end] of [[0,0],[0,1],[17,3199],[6399,6402],[7*3200-1,7*3200],[491,13579]]){
    assert.deepEqual(Buffer.concat([...readRange(dir,track,start,end)]),expected.subarray(start*8,end*8));
  }
  assert.throws(()=>[...readRange(dir,track,7*3200-1,7*3200+1)],/Uncommitted/);
  assert.throws(()=>[...readRange(dir,track,-1,7)],/Invalid/);
  assert.deepEqual((await clockWindow(store,id,track,1,4)).wav.subarray(44),expected.subarray(3200*8,5*3200*8));
  await end(7);assert.equal(track.segments.length,4);
  assert.equal(track.integrity.status,'COMPLETE');
  assert.equal(fs.existsSync(path.join(dir,tid,'original.wav')),false);
  assert.equal(fs.readdirSync(path.join(dir,tid)).filter(x=>x.endsWith('.f32le')).length,0);
  const full=Buffer.concat([wavHeader(track,7*3200),expected]);
  assert.deepEqual(Buffer.concat([...wavBytes(dir,track,41,91273)]),full.subarray(41,91273));
  assert.equal(wavHeader(track,2**30).subarray(0,4).toString(),'RF64');
  assert.throws(()=>readChunk(dir,track,{file:'../state.json',byte_count:1}),/Invalid/);
});

test('standalone historical WAV range verifies the original floating-point payload',t=>{
  const {dir,tid,track,pcm}=fixture(t),data=pcm(1),n=data.length/8,bytes=Buffer.concat([wavHeader(track,n),data]);
  const old={...track,storage:null,chunks:[],integrity:{status:'COMPLETE'},audio:{file:tid+'/original.wav',
    sample_count:n,sha256:createHash('sha256').update(bytes).digest('hex')}};
  fs.writeFileSync(path.join(dir,old.audio.file),bytes);
  assert.deepEqual(Buffer.concat([...readRange(dir,old,11,50)]),data.subarray(88,400));
  assert.throws(()=>[...readRange(dir,{...old,integrity:{status:'INCOMPLETE'}},0,1)],/Unavailable/);
  old.audio.sha256='invalid';assert.throws(()=>[...readRange(dir,old,0,1)],/digest/);
});
test('quota, disk headroom and pending grants cannot acknowledge an unavailable range',async t=>{
  const a=fixture(t,{maxMeetingBytes:25600,maxTotalBytes:25600});await a.put(0);
  await assert.rejects(a.put(1),/quota/);assert.equal(a.track.bytes,25600);
  const b=fixture(t,{minFreeBytes:Number.MAX_SAFE_INTEGER});await assert.rejects(b.put(0),/headroom/);
  assert.equal(b.track.bytes,0);
  const c=fixture(t);assert.equal(c.store.maxMeetingBytes,10*1024**3);assert.equal(c.store.maxTotalBytes,30*1024**3);await c.put(0);await c.put(2);
  assert.throws(()=>[...readRange(c.dir,c.track,3199,6401)],/Uncommitted/);
  c.store.faultPoint=stage=>{if(stage==='data_synced')throw Object.assign(Error('Injected ENOSPC'),{code:'ENOSPC'});};
  await assert.rejects(c.put(3),/ENOSPC/);assert.equal(c.track.chunks.length,2);
  c.store.end(c.id,c.user);c.store.finalize(c.id);
  assert.equal(c.track.integrity.status,'INCOMPLETE');
  assert.deepEqual(c.track.recovery.gaps.map(g=>[g.start,g.end]),[[3200,6400],[9600,null]]);
  assert.ok(c.track.integrity.issues.some(i=>i.includes('UNCOMMITTED_SEGMENT_BYTES')));
});

for(const stage of ['rotation','torn_append','append','data_synced','before_index','uncommitted_index','committed','before_manifest','published']){
  test('process exit at '+stage+' recovers only indexed samples',async t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'mia-crash-')),id=randomUUID(),user='test@fixture.test';
    const script=`
      import fs from 'node:fs';import path from 'node:path';
      import {CaptureStore} from ${JSON.stringify(new URL('../multitrack/store.js',import.meta.url).href)};
      const [root,id,stage,user]=process.argv.slice(1);
      const store=new CaptureStore(root,{segmentSeconds:1}),s=store.configure(id,user,[user]);s.primaryCapture=true;
      const t=store.start(id,user,'s',{turn_id:'fixture',sample_rate:8000,channels:1,consent:true,format:'f32le-interleaved',source_settings:{}});
      const put=n=>store.persistChunk(id,t.track_id,user,'s',{sequence:n,first_sample:n*8000,pcm:Buffer.alloc(32000)},()=>{});
      await put(0);store.faultPoint=(at,c)=>{
        if(at==='rotation'&&stage==='torn_append'){
          fs.writeFileSync(path.join(store.dir(id),t.track_id,c.segment),Buffer.alloc(17),{flag:'wx'});process.exit(73);
        }
        if(at==='before_index'&&stage==='uncommitted_index'){
          t.chunks.db.exec('BEGIN IMMEDIATE');t.chunks.commit(c);process.exit(73);
        }
        if(at===stage)process.exit(73);
      };await put(1);
      store.close(id,t.track_id,user,'s',{final_sample:16000,final_sequence:2});store.end(id,user);store.finalize(id);
    `;
    const child=spawnSync(process.execPath,['--input-type=module','-e',script,root,id,stage,user],{windowsHide:true});
    assert.equal(child.status,73,child.stderr.toString());
    const reopened=new CaptureStore(root),track=reopened.required(id).tracks[0];
    t.after(()=>{reopened.closeIndexes();fs.rmSync(root,{recursive:true,force:true});});
    const count=['committed','before_manifest','published'].includes(stage)?2:1;
    assert.equal(track.chunks.length,count);
    assert.equal(Buffer.concat([...readRange(reopened.dir(id),track,0,count*8000)]).length,count*32000);
    assert.equal(track.integrity.status,['before_manifest','published'].includes(stage)?'COMPLETE':'INCOMPLETE');
  });
}

test('shadow verification, publication CAS, pinned generation, corrupt archive and raw retention',async t=>{
  const {store,track,tid,id,dir,put,end,user}=fixture(t);
  for(let n=0;n<7;n++)await put(n);await end(7);
  const before=store.pin(id,tid),chunk=track.chunks.get(0);
  const raw=readChunk(dir,track,chunk,before.generation);
  const floor=store.minFreeBytes;store.minFreeBytes=Number.MAX_SAFE_INTEGER;
  await assert.rejects(archiveTrack(store,id,tid),/headroom/);store.minFreeBytes=floor;
  await assert.rejects(archiveTrack(store,id,tid,{onStage:(stage,file)=>{
    if(stage==='candidate'){const fd=fs.openSync(file,'r+');try{fs.writeSync(fd,Buffer.alloc(4),0,4,0);}finally{fs.closeSync(fd);}}
  }}));
  assert.deepEqual(readChunk(dir,track,chunk,before.generation),raw);
  const failAt=stage=>actual=>{if(actual===stage)throw Error('Injected publication failure');};
  for(const stage of ['candidate','verified']){
    await assert.rejects(archiveTrack(store,id,tid,{publish:true,onStage:failAt(stage)}),/Injected/);
    assert.equal(fs.existsSync(path.join(dir,tid,'archive-v1.json')),false);
  }
  const verified=await archiveTrack(store,id,tid);
  assert.equal(verified.state,'ARCHIVE_VERIFIED');assert.equal(track.archive_generation,undefined);
  await assert.rejects(archiveTrack(store,id,tid,{publish:true,onStage:failAt('published')}),/Injected/);
  const after=store.pin(id,tid);
  assert.equal(after.generation.generation,1);
  assert.equal(before.generation,null);
  assert.throws(()=>store.delete(id,user),/Wait/);
  assert.deepEqual(readChunk(dir,track,chunk,after.generation),raw);
  assert.deepEqual(readChunk(dir,track,chunk,before.generation),raw);
  assert.equal(before.track.audio.sha256,after.track.audio.sha256);
  await assert.rejects(archiveTrack(store,id,tid,{publish:true}),/already published/);
  const mirror=fs.mkdtempSync(path.join(os.tmpdir(),'mia-archive-only-test-'));
  t.after(()=>fs.rmSync(mirror,{recursive:true,force:true}));
  fs.mkdirSync(path.join(mirror,tid));
  const archive=after.generation.segments[chunk.segment];
  for(const name of [archive.name,archive.index])fs.copyFileSync(path.join(dir,tid,name),path.join(mirror,tid,name));
  assert.deepEqual(readChunk(mirror,track,chunk,after.generation),raw);
  const broken=fs.openSync(path.join(mirror,tid,archive.name),'r+');try{fs.writeSync(broken,Buffer.alloc(5),0,5,0);}finally{fs.closeSync(broken);}
  assert.throws(()=>readChunk(mirror,track,chunk,after.generation),/ENOENT/);
  const packed=path.join(dir,tid,after.generation.segments[chunk.segment].name);
  const fd=fs.openSync(packed,'r+');try{fs.writeSync(fd,Buffer.alloc(5),0,5,0);}finally{fs.closeSync(fd);}
  assert.deepEqual(readChunk(dir,track,chunk,after.generation),raw);
  assert.ok(fs.existsSync(path.join(dir,tid,chunk.segment)));
  assert.match(verified.raw_gc,/BLOCKED/);
  before.release();after.release();assert.throws(()=>store.delete(id,user),/BLOCKED_RAW_RECLAMATION/);
});

test('registered export survives until release and interrupted download is reclaimed on restart',async t=>{
  const {store,id,user,put,end,root}=fixture(t);await put(0);await end(1);
  const downloaded=await store.bundle(id,user,true);
  assert.ok(fs.statSync(downloaded).size>0);assert.equal(store.required(id).temporary_exports.length,1);
  store.finishDownload(id,downloaded);assert.equal(fs.existsSync(downloaded),false);
  const interrupted=await store.bundle(id,user,true);
  const original=path.join(store.dir(id),'prior-evidence.zip');fs.writeFileSync(original,'historical evidence');
  store.closeIndexes();
  const reopened=new CaptureStore(root);
  try{assert.equal(fs.existsSync(interrupted),false);assert.equal(fs.readFileSync(original,'utf8'),'historical evidence');}
  finally{reopened.closeIndexes();}
});
test('lost native process replays contiguous committed audio without re-emitting revisions',async t=>{
  const {store,id,track,put,end}=fixture(t);
  for(let n=0;n<3;n++)await put(n);await end(3);
  const worker=new StreamingWorker(store,process.cwd());let killed=false;
  worker.call=async msg=>{
    if(msg.first===3200&&!killed){killed=true;worker.failed=true;throw Error('S01 worker lost');}
    const seq=msg.first/3200;
    return {processed:msg.first+(msg.eof?0:3200),finalized:msg.eof?msg.first:0,
      rows:msg.eof?[]:[{key:0,revision:seq+1,text:'r'+seq,status:seq===2?'FINAL':'PARTIAL',source_sample_start:0,source_sample_end:msg.first+3200}]};
  };
  worker.add(id,track);await worker.pump();
  const j=worker.journal(id);assert.equal(j.mark(track.track_id).status,'FINALIZED');
  assert.equal(j.db.prepare('SELECT count(*) AS n FROM events').get().n,3);
  worker.close();
});
