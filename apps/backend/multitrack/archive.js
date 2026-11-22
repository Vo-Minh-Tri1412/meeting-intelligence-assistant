import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {zstdCompress} from 'node:zlib';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {decodeFrame,readChunk,readArchiveChunk} from './sourceReader.js';

const compress=promisify(zstdCompress);
const busy=new WeakSet();

async function publishExclusive(file,value){
  const temp=file+'.candidate-'+randomUUID(),fd=await fs.promises.open(temp,'wx',0o600);
  try{await fd.writeFile(JSON.stringify(value));await fd.sync();}finally{await fd.close();}
  // Same-volume exclusive publication. Interrupted candidates remain inspectable.
  await fs.promises.link(temp,file);
  await fs.promises.unlink(temp);
}

async function verifyPublishedIndex(dir,track,manifest,available,throttle){
  if(manifest.track_id!==track.track_id||manifest.recording_epoch!==track.recording_epoch||
    manifest.format!==track.format||manifest.sample_rate!==track.sample_rate||manifest.channels!==track.channels)
    throw Error('Archive identity mismatch');
  for(const seg of track.segments){
    const archive=manifest.segments[seg.id],digest=createHash('sha256');
    if(!archive||!/^archive-[a-f0-9-]{36}\.zst$/.test(archive.name)||archive.sha256!==seg.sha256)throw Error('Archive seal mismatch');
    for await(const bytes of fs.createReadStream(path.join(dir,track.track_id,archive.name))){digest.update(bytes);await throttle(bytes.length);}
    if(digest.digest('hex')!==archive.archive_sha256)throw Error('Archive bytes changed');
    const hash=createHash('sha256');let length=0;
    for(const c of track.chunks.range(seg.start,seg.end)){
      available();const raw=readArchiveChunk(dir,track,c,manifest);hash.update(raw);length+=raw.length;await throttle(raw.length);
    }
    if(length!==seg.bytes||hash.digest('hex')!==seg.sha256)throw Error('Persisted archive index mismatch');
  }
}

export async function archiveTrack(store,id,tid,{publish=false,bytesPerSecond=4000000,cpuShare=.5,onStage}={}){
  if(!Number.isSafeInteger(bytesPerSecond)||bytesPerSecond<=0||!Number.isFinite(cpuShare)||cpuShare<=0||cpuShare>1)throw Error('Invalid archive I/O budget');
  if(busy.has(store))throw Error('Archive worker busy');
  const [state,t]=store.track(id,tid);
  if(state.phase!=='FINALIZED'||!t.storage||t.integrity?.status!=='COMPLETE')throw Error('Verified sealed track required');
  const dir=store.dir(id),folder=path.join(dir,tid),pointer=path.join(folder,'archive-v1.json');
  const available=()=>{
    if([...store.cache.values()].some(s=>s.phase==='OPEN'||s.phase==='FINALIZING'||s.job?.status==='RUNNING'||s.job?.status==='QUEUED')||
       store.streaming?.running||store.exportLocks.size||store.writes?.size)throw Error('Archive deferred for capture, ASR, Batch or export');
    const disk=fs.statfsSync(folder);
    if(disk.bavail*disk.bsize<store.minFreeBytes+2*t.bytes)throw Error('Archive disk headroom');
  };
  available();
  if(fs.existsSync(pointer))throw Error('Archive generation already published');
  busy.add(store);
  const lease=store.pin(id,tid),started=performance.now(),cpu=process.cpuUsage();
  let size=0,sourceBytes=0,ioBytes=0;
  const throttle=async n=>{
    ioBytes+=n;
    const usage=process.cpuUsage(cpu),elapsed=performance.now()-started;
    const wait=Math.max(ioBytes/bytesPerSecond*1000,(usage.user+usage.system)/1000/cpuShare)-elapsed;
    if(wait>1)await delay(wait);
  };
  try{
    const shadow=path.join(folder,'verified-v1.json');
    if(fs.existsSync(shadow)){
      const existing=JSON.parse(await fs.promises.readFile(shadow));
      await verifyPublishedIndex(dir,t,existing,available,throttle);
      if(publish){
        available();await fs.promises.link(shadow,pointer);
        Object.defineProperty(t,'archive_generation',{value:existing,configurable:true});
        await onStage?.('published',pointer);
      }
      return {state:publish?'ARCHIVE_PUBLISHED':'ARCHIVE_VERIFIED',manifest:shadow,...existing.metrics,raw_gc:existing.raw_gc};
    }
    const held=fs.readdirSync(folder).filter(n=>/^(archive-|frames-|verified-)/.test(n)).reduce((sum,n)=>sum+fs.statSync(path.join(folder,n)).size,0);
    if(held+t.bytes*1.1+65536>store.derivativeBudget)throw Error('Archive candidate retention budget exhausted; evidence retained');
    const manifest={generation:1,meeting_id:id,track_id:tid,turn_id:t.turn_id,recording_epoch:t.recording_epoch,
      sample_rate:t.sample_rate,channels:t.channels,format:t.format,gaps:[],segments:{},raw_gc:'BLOCKED_NO_VERIFIED_INDEPENDENT_RESTORE'};
    for(const seg of t.segments){
      const name='archive-'+randomUUID()+'.zst',file=path.join(folder,name);
      const fd=await fs.promises.open(file,'wx',0o600);
      const sourceHash=createHash('sha256'),packedHash=createHash('sha256'),frames={};
      let offset=0,cursor=seg.start;
      try{
        for(const c of t.chunks.range(seg.start,seg.end)){
          available();
          if(c.segment!==seg.id||c.first_sample!==cursor)throw Error('Unsealed or discontinuous segment');
          const raw=readChunk(dir,t,c,null),out=await compress(raw);
          await fd.writeFile(out);packedHash.update(out);sourceHash.update(raw);
          frames[c.sequence]={start:offset,length:out.length};offset+=out.length;cursor+=c.sample_count;sourceBytes+=raw.length;
          await throttle(raw.length+out.length);
        }
        await fd.sync();
      }finally{await fd.close();}
      await onStage?.('candidate',file);
      if(sourceHash.digest('hex')!==seg.sha256||cursor!==seg.end)throw Error('Segment source seal mismatch');
      const check=createHash('sha256');
      for(const c of t.chunks.range(seg.start,seg.end)){
        available();
        check.update(decodeFrame(file,frames[c.sequence],c));await throttle(frames[c.sequence].length);
      }
      if(check.digest('hex')!==seg.sha256||fs.statSync(file).size!==offset)throw Error('Archive verification failed');
      const index='frames-'+randomUUID()+'.json';
      await publishExclusive(path.join(folder,index),frames);
      manifest.segments[seg.id]={...seg,name,index,archive_sha256:packedHash.digest('hex'),archive_bytes:offset};
      size+=offset;
    }
    manifest.metrics={source_bytes:sourceBytes,archive_bytes:size,ratio:size/sourceBytes,elapsed_ms:performance.now()-started,cpu_us:process.cpuUsage(cpu)};
    await verifyPublishedIndex(dir,t,manifest,available,throttle);
    await publishExclusive(shadow,manifest);
    await onStage?.('verified',shadow);
    if(publish){
      available();
      // Exactly one successor to sealed generation zero. Hard-link CAS cannot replace another publisher.
      await fs.promises.link(shadow,pointer);
      Object.defineProperty(t,'archive_generation',{value:manifest,configurable:true});
      await onStage?.('published',pointer);
    }
    return {state:publish?'ARCHIVE_PUBLISHED':'ARCHIVE_VERIFIED',manifest:shadow,...manifest.metrics,raw_gc:manifest.raw_gc};
  }finally{busy.delete(store);lease.release();}
}
