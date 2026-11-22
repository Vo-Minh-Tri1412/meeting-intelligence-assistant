import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {createHash} from 'node:crypto';
import {SegmentIndex} from './segmentIndex.js';
import {readChunk,wavHeader} from './sourceReader.js';
import {recoverRuns} from './recovery.js';

export function sealTrack(dir,t){
  let cursor=0,seq=0;
  const issues=[];
  if(!t.closed)issues.push('MISSING_FINAL_FLUSH');
  if(t.failure)issues.push(t.failure);
  const hashWav=createHash('sha256').update(wavHeader(t,t.bytes/(4*t.channels)));
  for(const name of t.chunks.auditTails())issues.push('UNCOMMITTED_SEGMENT_BYTES:'+name);
  const segments=new Map();
  for(const c of t.chunks){
    try{const raw=readChunk(dir,t,c);hashWav.update(raw);
      if(!segments.has(c.segment))segments.set(c.segment,{id:c.segment,start:c.first_sample,end:c.first_sample,bytes:0,hash:createHash('sha256'),first_graph_frame:c.graph_frame??null});
      const seg=segments.get(c.segment);seg.hash.update(raw);seg.bytes+=raw.length;seg.end=c.first_sample+c.sample_count;
    }catch{issues.push('HASH_OR_SIZE_MISMATCH:'+c.sequence);}
    if(c.sequence!==seq||c.first_sample!==cursor)issues.push('GAP_OR_ORDER:'+seq+':'+cursor);
    seq=c.sequence+1;cursor=c.first_sample+c.sample_count;
  }
  t.segments=Array.from(segments.values(),({hash,...seg})=>({...seg,sha256:hash.digest('hex')}));
  if(!cursor||cursor!==t.final_sample||seq!==t.final_sequence)issues.push('EOF_COVERAGE_MISMATCH');
  t.integrity={status:issues.length?'INCOMPLETE':'COMPLETE',issues,source_sample_count:cursor,accepted_sample_count:t.bytes/(4*t.channels)};
  if(issues.length){t.recovery=recoverRuns(dir,t);}
  else t.audio={file:t.track_id+'/original.wav',virtual:true,sha256:hashWav.digest('hex'),sample_rate:t.sample_rate,channels:t.channels,sample_count:cursor,format:'WAV_IEEE_FLOAT32_ORIGINAL_CAPTURE'};
  return {segments:t.segments,integrity:t.integrity,...(t.audio?{audio:t.audio}:{}),...(t.recovery?{recovery:t.recovery}:{})};
}

export async function sealInWorker(dir,tracks){
  const records=tracks.map(({chunks,...track})=>track);
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{dir,records}});
    worker.once('message',resolve);
    worker.once('error',reject);
    worker.once('exit',code=>{if(code)reject(Error('Seal worker exited '+code));});
  });
}

if(!isMainThread&&workerData?.records){
  const {dir,records}=workerData;
  const output={};
  for(const track of records){
    track.chunks=new SegmentIndex(dir,track,true);
    try{output[track.track_id]=sealTrack(dir,track);}finally{track.chunks.close();}
  }
  parentPort.postMessage(output);
}
