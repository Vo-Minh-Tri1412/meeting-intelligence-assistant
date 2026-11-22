import {readChunk,wavHeader} from './sourceReader.js';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export function recoverRuns(dir,track) {
  const runs=[],gaps=[];
  let cursor=0,start=null;
  const ordered=(a,b)=>track.chunks.range?track.chunks.range(a,b):track.chunks.filter(c=>c.first_sample>=a&&c.first_sample<b).sort((c,d)=>c.first_sample-d.first_sample);
  const flush=()=>{
    if(start===null)return;
    const end=cursor;
    const file=`${track.track_id}/recovered-${start}-${end}.wav`;
    const header=wavHeader(track,end-start);
    const target=path.join(dir,file),temp=target+'.tmp',fd=fs.openSync(temp,'w'),digest=createHash('sha256');
    try {
      fs.writeFileSync(fd,header);digest.update(header);
      for(const chunk of ordered(start,end)){const raw=readChunk(dir,track,chunk);fs.writeFileSync(fd,raw);digest.update(raw);}
      fs.fsyncSync(fd);
    } finally {fs.closeSync(fd);}
    const sha256=digest.digest('hex');
    if(fs.existsSync(target)){
      const existing=createHash('sha256'),input=fs.openSync(target,'r'),buffer=Buffer.alloc(65536);
      try {let n;while((n=fs.readSync(input,buffer))>0) existing.update(buffer.subarray(0,n));} finally{fs.closeSync(input);}
      if(existing.digest('hex')!==sha256)throw Error('Recovery artifact conflict');
      fs.unlinkSync(temp);
    }else fs.renameSync(temp,target);
    runs.push({file,sha256,source_start_sample:start,source_end_sample:end,sample_count:end-start,sample_rate:track.sample_rate,channels:track.channels,status:'INCOMPLETE'});
    start=null;
  };
  for(const c of ordered(0,Number.MAX_SAFE_INTEGER)){
    try{readChunk(dir,track,c);}catch{continue;}
    if(c.first_sample!==cursor){flush();gaps.push({status:'MISSING_AUDIO',start:cursor,end:c.first_sample});}
    start??=c.first_sample;cursor=c.first_sample+c.sample_count;
  }
  flush();
  if(track.final_sample==null||cursor<track.final_sample)gaps.push({status:'MISSING_AUDIO',start:cursor,end:track.final_sample??null});
  if(track.graph_gap&&!gaps.some(g=>g.end===null))gaps.push({status:'MISSING_AUDIO',start:track.graph_gap.source_start,end:null,graph:track.graph_gap});
  return {runs,gaps};
}