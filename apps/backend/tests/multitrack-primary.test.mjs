import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {CaptureStore} from '../multitrack/store.js';
import {clockWindow} from '../multitrack/clockWindow.js';
import {clockFit,project} from '../multitrack/timeline.js';
import {ingestEvidence} from '../multitrack/synchronization.js';
import {StreamingJournal,StreamingWorker} from '../multitrack/streaming.js';
import {snapshot,serviceIdentity} from '../multitrack/snapshots.js';
import {requestTurn,approveTurn,requireGrant,endTurn} from '../multitrack/turns.js';
import {captureModeHandler} from '../controllers/captureMode.js';
import {captureSettings} from '../data/meets.js';
import {setTimeout as delay} from 'node:timers/promises';

function fixture(t,count=1){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mia-primary-test-'));
  const cleanup=[];t.after(()=>{for(const fn of cleanup)fn();fs.rmSync(root,{recursive:true,force:true});});
  const id=randomUUID(),roster=Array.from({length:count},(_,i)=>'test'+i+'@example.test');
  const store=new CaptureStore(root),state=store.configure(id,roster[0],roster);
  const start=i=>{
    const user=roster[i],socketId='session'+i,turn=requestTurn(state,user,socketId);
    approveTurn(state,roster[0],turn.turn_id,count);
    return store.start(id,user,socketId,{turn_id:turn.turn_id,consent:true,format:'f32le-interleaved',
      channels:1,sample_rate:8000,source_settings:{fixture:true}});
  };
  const chunk=(track,sequence,first_sample,count)=>store.chunk(id,track.track_id,track.participant_id,
    track.socket_id,{sequence,first_sample,pcm:Buffer.alloc(count*4)});
  return {root,id,roster,store,state,start,chunk,cleanup};
}

test('Analyze waits for its S02 cut even if the track closes before EOF is processed',async t=>{
  const track={track_id:'mic',s02_shadow_merge_gap_ms:300,closed:false};
  const state={phase:'OPEN',tracks:[track]};
  const store={required:()=>state,chunkIndex:()=>({next:11}),save(){}};
  const worker=new StreamingWorker(store,null,1,{shadow:true});
  const mark={seq:10,status:'RUNNING'};
  t.mock.method(worker,'journal',()=>({mark:()=>mark}));
  t.mock.method(worker,'requestShadowAdmission',()=>{
    track.closed=true;
    mark.seq=11;
  });
  await worker.finalizeForAnalysis('meeting');
  assert.deepEqual(track.s02_analyze_cuts,[10]);
  assert.equal(mark.status,'RUNNING');
});

test('rollout changes new-room settings only and rejects unsupported capacity',()=>{
  const names=['MULTITRACK_PRIMARY_ENABLED','MULTITRACK_CAPTURE_ENABLED','MULTITRACK_MIC_CAPACITY'];
  const old=names.map(k=>process.env[k]);
  try{
    process.env.MULTITRACK_PRIMARY_ENABLED='false';process.env.MULTITRACK_CAPTURE_ENABLED='true';assert.deepEqual(captureSettings(1),{captureMode:'MULTITRACK',micCapacity:1,primaryStreaming:true});
    process.env.MULTITRACK_PRIMARY_ENABLED='true';process.env.MULTITRACK_CAPTURE_ENABLED='false';
    assert.throws(()=>captureSettings(),/unavailable/);
    process.env.MULTITRACK_CAPTURE_ENABLED='true';process.env.MULTITRACK_MIC_CAPACITY='10';
    assert.equal(captureSettings(7).micCapacity,7);assert.equal(captureSettings().captureMode,'MULTITRACK');
    assert.throws(()=>captureSettings(11),/capacity/);
  }finally{names.forEach((k,i)=>{if(old[i]===undefined)delete process.env[k];else process.env[k]=old[i];});}
});

test('venue links resolve the persisted mode even with a conflicting query',async()=>{
  const id=randomUUID();let record={meetId:id,captureMode:'MULTITRACK'};
  const handler=captureModeHandler(async key=>key===id?record:null);
  const response={sendStatus(status){return status;},set(){return this;},json(value){return value;}};
  const req={session:{user:{emailId:'a@example.test'}},params:{id},query:{multitrack:'0'}};
  assert.equal((await handler(req,response)).mode,'MULTITRACK');
  record={meetId:id};assert.equal((await handler(req,response)).mode,'LEGACY');
  record={meetId:id,captureMode:'INVALID'};assert.equal(await handler(req,response),409);
  assert.equal(await handler({...req,session:{}},response),401);
});
test('identical PCM retries share the pending durable commit and verify already saved data',async t=>{
  const {store,state,id,start}=fixture(t);
  state.primaryCapture=true;
  const track=start(0);
  const append=store.appendSegment.bind(store);
  const gate=Promise.withResolvers(), entered=Promise.withResolvers();
  store.appendSegment=async(record,bytes,timing)=>{
    if(record.c.sequence===0){entered.resolve();await gate.promise;}
    return append(record,bytes,timing);
  };
  const telemetry=[];
  store.observe=row=>telemetry.push(row);
  const submit=(sequence,pcm=Buffer.alloc(320),authorize=()=>{})=>
    store.persistChunk(id,track.track_id,track.participant_id,track.socket_id,{
      sequence,first_sample:sequence*80,graph_frame:128+sequence*80,pcm,
    },authorize);
  const writes=Array.from({length:16},(_,seq)=>submit(seq));
  await entered.promise;
  let acknowledged=false, authorized=true;
  const same=submit(0).then(result=>{acknowledged=true;return result;});
  const revoked=assert.rejects(submit(0,Buffer.alloc(320),()=>{
    if(!authorized)throw Error('Grant revoked');
  }),/Grant revoked/);
  const settled=Promise.allSettled([...writes,same,revoked]);
  try{
    await assert.rejects(submit(16),/Capture write queue full/);
    await assert.rejects(submit(0,Buffer.alloc(320,1)),/Conflicting chunk retry/);
    assert.equal(store.writes.get(track.track_id).inFlight.size,16);
    assert.equal(store.chunkIndex(track).length,0);
    assert.equal(acknowledged,false);
    authorized=false;
  }finally{gate.resolve();await settled;}
  try{
    assert.ok((await settled).every(result=>result.status==='fulfilled'));
    const original=await writes[0],shared=await same;
    const resend=await submit(0);
    assert.equal(shared.duplicate,true);
    assert.equal(resend.duplicate,true);
    assert.equal(shared.sha256,original.sha256);
    assert.equal(resend.sha256,original.sha256);
    assert.equal(store.chunkIndex(track).length,16);
    assert.equal(track.bytes,16*320);
    assert.equal(store.writes.has(track.track_id),false);
    assert.deepEqual(telemetry.filter(row=>row.stage==='capture_retry').map(row=>row.outcome),
      ['shared','shared','queue_full','already_committed']);
    assert.ok(telemetry.filter(row=>row.stage==='capture').every(row=>
      [row.queue_ms,row.pcm_write_ms,row.pcm_fsync_ms,row.index_commit_ms].every(Number.isFinite)));
  }finally{
    await store.releaseWriter(track.track_id);
    store.closeIndexes();
  }
});

test('100 listeners compete for five grants without allocating capture for listeners',async t=>{
  const {state,roster}=fixture(t,100);
  const turns=roster.map((user,i)=>requestTurn(state,user,'s'+i));
  const approvals=await Promise.allSettled(turns.map(turn=>Promise.resolve().then(()=>approveTurn(state,roster[0],turn.turn_id,5))));
  assert.equal(approvals.filter(x=>x.status==='fulfilled').length,5);assert.equal(state.tracks.length,0);
  endTurn(state,turns[0].turn_id,roster[0],'s0','REVOKED');
  assert.throws(()=>requireGrant(state,roster[0],'s0',turns[0].turn_id),/grant/);
  approveTurn(state,roster[0],turns[5].turn_id,5);
  assert.throws(()=>requireGrant(state,roster[5],'replacement-session',turns[5].turn_id),/grant/);
});

test('decoder admission pressure leaves capture and its durable ACK independent',t=>{
  const {store,id,start,chunk,cleanup}=fixture(t,2),first=start(0),second=start(1);
  const worker=new StreamingWorker(store,process.cwd(),1);cleanup.push(()=>worker.close());
  worker.add(id,first);worker.add(id,second);
  assert.equal(worker.journal(id).mark(second.track_id).status,'BLOCKED_OVERLOAD');
  const saved=chunk(second,0,0,80);
  assert.equal(saved.sample_count,80);assert.equal(second.bytes,320);
});

test('shadow recovers unprocessed PCM at bounded admission without duplicating a FINAL',async t=>{
  const {store,id,start,chunk,cleanup}=fixture(t,2);
  const tracks=[start(0),start(1)];
  for(const track of tracks){
    track.s02_shadow_max_seconds=10;
    chunk(track,0,0,80);
    chunk(track,1,80,80);
    store.close(id,track.track_id,track.participant_id,track.socket_id,{final_sample:160,final_sequence:2});
  }
  const row=start=>({key:String(start),revision:1,source_sample_start:start,source_sample_end:start+80,status:'FINAL',
    text:'bảy bảy',context_sample_start:start,context_sample_end:start+80,boundary:'FORCED'});
  const first=new StreamingJournal(store.dir(id),true);
  first.commit(tracks[0],{rows:[row(0)],processed:80,finalized:80},1,80,'RUNNING');
  first.db.close();
  const worker=new StreamingWorker(store,process.cwd(),1,{shadow:true});
  cleanup.push(()=>worker.close());
  const dispatches=[];
  worker.call=async message=>{
    dispatches.push([message.track_id,message.first]);
    const end=message.first+(message.eof?0:80);
    return {rows:message.eof?[]:[row(message.first)],processed:end,finalized:end,buffered_samples:0};
  };
  worker.recoverCommitted();
  while(worker.running)await delay(5);
  const journal=worker.journal(id);
  assert.deepEqual(dispatches.map(([track])=>track),tracks.flatMap(track=>Array(3).fill(track.track_id)));
  assert.ok(tracks.every(track=>journal.mark(track.track_id).status==='FINALIZED'));
  const rows=journal.db.prepare('SELECT row FROM events ORDER BY id').all().map(({row})=>JSON.parse(row));
  assert.equal(rows.length,4);
  assert.deepEqual(rows.map(r=>r.source_sample_start),[0,80,0,80]);
  assert.ok(rows.every(r=>r.namespace==='live_s02_shadow'&&r.text==='bảy bảy'));
  const reader={identity:'shadow-qa'};
  const response=await snapshot(store,journal,id,{},reader);
  assert.equal(response.status,'PARTIAL');
  assert.equal(response.unmapped_segments.length,4);
  assert.ok(response.unmapped_segments.every(r=>r.start_ms===null));
  const s01=new StreamingJournal(store.dir(id));
  cleanup.push(()=>s01.db.close());
  await assert.rejects(snapshot(store,s01,id,{since_cursor:response.next_cursor},reader),/Invalid cursor/);
  await assert.rejects(snapshot(store,journal,id,{policy:'INCLUDE_PARTIAL'},reader),/FINAL_ONLY/);
  assert.equal(s01.db.prepare('SELECT count(*) AS n FROM events').get().n,0);
});
test('one hour of actual committed mono samples in one epoch, accelerated 1s chunks',t=>{
  const {store,id,roster,start,chunk}=fixture(t),track=start(0);
  for(let seq=0;seq<3600;seq++)chunk(track,seq,seq*8000,8000);
  assert.equal(store.chunkIndex(track).next,3600);
  store.close(id,track.track_id,roster[0],track.socket_id,{final_sample:28800000,final_sequence:3600});
  store.end(id,roster[0]);store.finalize(id);
  assert.equal(track.audio.sample_count,28800000);assert.equal(track.integrity.status,'COMPLETE');
  assert.equal(fs.statSync(path.join(store.dir(id),track.audio.file)).size,115200044);
});

test('restart preserves two committed runs and explicit open-ended loss',t=>{
  const {store,root,id,start,chunk}=fixture(t),track=start(0);
  chunk(track,0,0,80);chunk(track,2,160,80);
  const reopened=new CaptureStore(root),saved=reopened.required(id).tracks[0];
  assert.equal(saved.bytes,640);assert.equal(saved.integrity.status,'INCOMPLETE');
  assert.deepEqual(saved.recovery.gaps.map(g=>[g.start,g.end]),[[80,160],[240,null]]);
  assert.deepEqual(saved.recovery.runs.map(r=>r.sample_count),[80,80]);assert.ok(reopened.required(id).recovery_hold);
});

test('active two-track scoped snapshots, overlap, late update, coverage and restart replay',async t=>{
  const {store,state,id,roster,start,chunk,cleanup}=fixture(t,3);
  const origin=Date.now()-20000;state.created_at=new Date(origin).toISOString();
  const tracks=[start(0),start(1)];state.turns.forEach(x=>{x.approvedAt=origin;});
  let journal=new StreamingJournal(store.dir(id));cleanup.push(()=>journal.db.close());
  const reader={identity:'analyzer'};
  for(const [i,track] of tracks.entries()){
    const pcm=Buffer.alloc(8000*4);for(const n of [0,1500,3000,4500,7999])pcm.writeFloatLE(.5,n*4);
    store.chunk(id,track.track_id,track.participant_id,track.socket_id,{sequence:0,first_sample:0,pcm});
    track.online_clock=clockFit([{sample:0,ms:0,error:1},{sample:4000,ms:501,error:2},{sample:7999,ms:1000,error:1}],8000);
    const window=await clockWindow(store,id,track,0,0),ref=await clockWindow(store,id,tracks[0],0,0);
    assert.equal(window.wav.readFloatLE(44+3000*4),.5);
    const annotations={method:'SHARED_AUDIBLE_EVENTS',operator_verified_audio:true,notes:'Programmed fixture impulses, no physical microphone',maximum_error_ms:15,
      source_audio_sha256:window.sha256,reference_audio_sha256:ref.sha256,reference_track_id:tracks[0].track_id,track_id:track.track_id,
      events:[0,1500,3000,4500,7999].map((n,k)=>({event_id:String(k),source_sample:n,reference_sample:n,source_uncertainty_samples:1,reference_uncertainty_samples:1}))};
    ingestEvidence(store,id,roster[0],annotations,{source:window,reference:ref});
    assert.equal(project(state,track,1600,4000).clock_status,'VALIDATED_RELATIVE');
    journal.commit(track,{rows:[{key:1,revision:1,source_sample_start:1600,source_sample_end:4000,status:i?'PARTIAL':'FINAL',text:'test'}],processed:8000,finalized:i?1000:8000},1,8000,'RUNNING');
  }
  const q={start_ms:240,end_ms:400,request_id:'first'},a=await snapshot(store,journal,id,q,reader);
  const partial=await snapshot(store,journal,id,{start_ms:240,end_ms:400,policy:'INCLUDE_PARTIAL'},reader);
  assert.equal(partial.segments.length,2);assert.equal(partial.segments.filter(r=>r.status==='PARTIAL').length,1);
  assert.equal(a.segments.length,1);assert.equal(a.status,'PARTIAL');assert.equal(a.segments[0].crosses_window_boundary,true);
  journal.commit(tracks[1],{rows:[{key:1,revision:2,source_sample_start:1600,source_sample_end:4100,status:'FINAL',text:'test final'}],processed:8000,finalized:8000},1,8000,'RUNNING');
  const [b,c]=await Promise.all([1,2].map(()=>snapshot(store,journal,id,{...q,request_id:'second'},reader)));
  assert.deepEqual(b,c);assert.equal(b.status,'COMPLETE');assert.equal(b.segments.length,2);
  assert.deepEqual(b.segments.map(x=>x.track_id),tracks.map(t=>t.track_id).sort());
  const delta=await snapshot(store,journal,id,{since_cursor:a.next_cursor},reader);assert.equal(delta.segments.length,1);assert.equal(delta.segments[0].revision,2);
  const t3=requestTurn(state,roster[2],'s3');approveTurn(state,roster[0],t3.turn_id,3);t3.approvedAt=origin+500;
  assert.equal((await snapshot(store,journal,id,{...q,request_id:'late'},reader)).status,'COMPLETE');
  assert.equal((await snapshot(store,journal,id,{start_ms:510,end_ms:600},reader)).status,'PARTIAL');
  journal.db.close();journal=new StreamingJournal(store.dir(id));assert.deepEqual(await snapshot(store,journal,id,q,reader),a);
  await assert.rejects(snapshot(store,journal,id,{...q,end_ms:401},reader),/reused/);
  await assert.rejects(snapshot(store,journal,randomUUID(),{since_cursor:a.next_cursor},reader),/scope/);
  state.sync_revision++;await assert.rejects(snapshot(store,journal,id,{since_cursor:a.next_cursor},reader),/Clock revision/);
  const token='x'.repeat(40),registry=[{identity:'analyzer',meetings:[id],sha256:createHash('sha256').update(token).digest('hex')}];
  assert.throws(()=>serviceIdentity({headers:{}},id,registry),/credential/);
  assert.throws(()=>serviceIdentity({headers:{authorization:'Bearer '+token}},randomUUID(),registry),/denied/);
  assert.equal(serviceIdentity({headers:{authorization:'Bearer '+token}},id,registry).identity,'analyzer');
});
