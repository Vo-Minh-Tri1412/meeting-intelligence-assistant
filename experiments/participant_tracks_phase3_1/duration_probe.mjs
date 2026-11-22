import {CaptureStore} from '../../apps/backend/multitrack/store.js';
import {readRange} from '../../apps/backend/multitrack/sourceReader.js';
import {sealInWorker} from '../../apps/backend/multitrack/sealTrack.js';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';

const [mode='accelerated',durationArg='14400',segmentArg='45',framesArg,rateArg='8000',channelsArg='1']=process.argv.slice(2);
const seconds=Number(durationArg),rate=Number(rateArg),channels=Number(channelsArg),frames=Number(framesArg??(mode==='paced'?rate/10:rate));
if(!Number.isSafeInteger(seconds*rate/frames))throw Error('Use a whole number of chunks');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mia-duration-')),user='fixture@local.test',id=randomUUID();
const store=new CaptureStore(root,{maxMeetingBytes:seconds*rate*4*channels+65536,maxTotalBytes:seconds*rate*4*channels+65536,segmentSeconds:Number(segmentArg)});
const state=store.configure(id,user,[user]);state.primaryCapture=true;
const track=store.start(id,user,'fixture',{turn_id:randomUUID(),consent:true,channels,sample_rate:rate,format:'f32le-interleaved',source_settings:{fixture:true}});
const source=createHash('sha256'),start=performance.now(),samples=seconds*rate,latencies=[];
const pcm=Buffer.alloc(frames*4*channels);for(let i=0;i<frames*channels;i++)pcm.writeFloatLE(.25*Math.sin(i/11),i*4);
let seq=0;
try{
  for(let cursor=0;cursor<samples;cursor+=frames){
    if(mode==='paced')await delay(Math.max(0,start+(cursor+frames)/rate*1000-performance.now()));
    const at=performance.now();pcm.writeFloatLE((seq%1000)/1024);
    await store.persistChunk(id,track.track_id,user,'fixture',{sequence:seq++,first_sample:cursor,graph_frame:cursor+128,pcm},()=>{});
    source.update(pcm);latencies.push(performance.now()-at);
  }
  const capture_ms=performance.now()-start;
  store.close(id,track.track_id,user,'fixture',{final_sample:samples,final_sequence:seq});store.end(id,user);
  store.finalize(id,await sealInWorker(store.dir(id),[track]));
  const output=createHash('sha256');for(const part of readRange(store.dir(id),track,0,samples))output.update(part);
  const expected=source.digest('hex'),pass=output.digest('hex')===expected&&track.integrity.status==='COMPLETE';
  const seek=[];for(let i=0;i<100;i++){const left=(i*209759)%(samples-128),now=performance.now();Buffer.concat([...readRange(store.dir(id),track,left,left+128)]);seek.push(performance.now()-now);}
  console.log(JSON.stringify({mode,seconds,rate,channels,seek_p95_ms:seek.sort((a,b)=>a-b)[94],segment_seconds:Number(segmentArg),capture_ms,elapsed_ms:performance.now()-start,
    committed_bytes:track.bytes,segments:track.segments.length,samples,sequences:seq,sha256:expected,pass,root,
    peak_rss_kib:process.resourceUsage().maxRSS,ack_p95_ms:latencies.sort((a,b)=>a-b)[Math.ceil(latencies.length*.95)-1]}));
  if(!pass)process.exitCode=1;
}finally{await store.closeWriters();store.closeIndexes();}
