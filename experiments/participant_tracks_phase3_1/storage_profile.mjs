// Local store/worker benchmark. No client clocks, network, or acoustic timing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {monitorEventLoopDelay} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {CaptureStore} from '../../apps/backend/multitrack/store.js';
import {BatchJobs} from '../../apps/backend/multitrack/jobs.js';
import {StreamingWorker} from '../../apps/backend/multitrack/streaming.js';

const [label='baseline',mode='full',countArg='6',secondsArg='30',rateArg='48000',signal='speech']=process.argv.slice(2);
const count=Number(countArg),seconds=Number(secondsArg),rate=Number(rateArg);
const fixtures=JSON.parse(fs.readFileSync(process.env.MIA_PROFILE_INPUTS||new URL('./private_evidence/technical_inputs/inputs.json',import.meta.url)));
if(process.env.MIA_PROFILE_TRACK!==undefined)fixtures.tracks=[fixtures.tracks[Number(process.env.MIA_PROFILE_TRACK)]];
const inputs=fixtures.tracks.map(t=>fs.readFileSync(t.file));
const root=fs.mkdtempSync(path.join(process.env.MIA_STORAGE_PROFILE_PARENT||os.tmpdir(),'mia-storage-profile-'));
const pressure=process.env.MIA_PROFILE_PRESSURE;
let backgroundId,backgroundResult,background,backgroundStart;
if(pressure){
  if(!['export','batch'].includes(pressure))throw Error('Use export or batch pressure');
  const input=path.resolve(process.env.MIA_PROFILE_PRESSURE_SOURCE);
  const frozen=JSON.parse(fs.readFileSync(path.join(input,'input_manifest.json')));
  backgroundId=frozen.meeting_id;
  const dest=path.join(root,backgroundId);
  fs.mkdirSync(dest);
  for(const file of ['state.json','input_manifest.json'])fs.copyFileSync(path.join(input,file),path.join(dest,file));
  for(const track of frozen.tracks){
    fs.cpSync(path.join(input,track.track_id),path.join(dest,track.track_id),{recursive:true,
      filter:f=>!path.basename(f).startsWith('transcript.')});
  }
}
const store=new CaptureStore(root),id=randomUUID(),emails=Array.from({length:count},(_,i)=>'mic'+i+'@fixture.test');
const state=store.configure(id,emails[0],emails);
state.primaryCapture=label!=='baseline';
const worker=new StreamingWorker(store,process.cwd(),count);
store.streaming=worker;
const tracks=emails.map((email,i)=>store.start(id,email,'socket'+i,{turn_id:randomUUID(),consent:true,format:'f32le-interleaved',channels:1,sample_rate:rate,source_settings:{fixture:true}}));
const rows=[],ack=[],cursors=[],events=[];
let start=0,live=true;
const percentile=(v,q)=>v.length?v.toSorted((a,b)=>a-b)[Math.ceil(v.length*q)-1]:null;
store.observe=row=>{
  rows.push(row);
  if(row.stage==='asr')for(const event of row.rows)events.push({...event,track:row.track,live,ms:performance.now()-start-event.source_sample_end*1000/rate});
};
const pieces=inputs.map((input,k)=>Array.from({length:60},(_,n)=>{
  const frames=rate/10,pcm=Buffer.alloc(frames*4);
  if(signal!=='silence')for(let i=0;i<frames;i++)pcm.writeFloatLE(input.readFloatLE(4*(Math.floor((n*frames+i)*fixtures.tracks[k].sample_rate/rate)%(input.length/4))),i*4);
  return pcm;
}));
const put=async n=>Promise.all(tracks.map(async(t,i)=>{
  const from=performance.now();
  await store.persistChunk(id,t.track_id,emails[i],'socket'+i,{sequence:n,first_sample:n*(rate/10),pcm:pieces[i%pieces.length][n%60]},()=>{});
  ack.push(performance.now()-from);
}));
let released=0;
if(mode==='replay'){
  for(let n=0;n<seconds*10;n++)await put(n);
  const index=store.chunkIndex.bind(store);
  store.chunkIndex=t=>({bySeq:{get:n=>n<released?index(t).bySeq.get(n):undefined}});
}
if(mode!=='capture')tracks.forEach(t=>worker.add(id,t));
let warmup_ms=null;
if(process.env.MIA_PROFILE_WARM==='1'&&mode!=='capture'){const at=performance.now();const reply=await worker.call({warm:true});if(!reply.warmed)throw Error('Model warmup failed');warmup_ms=performance.now()-at;}
const loop=monitorEventLoopDelay({resolution:10});loop.enable();
const cpu=()=>os.cpus().map(c=>c.times);
const before=cpu();
start=performance.now();
try{
  for(let n=0;n<seconds*10;n++){
    await delay(Math.max(0,start+(n+1)*100-performance.now()));
    if(mode!=='replay')await put(n);
    released=n+1;
    if(n===30&&pressure){
      const state=store.required(backgroundId);
      backgroundStart=performance.now();
      if(pressure==='export'){
        background=(async()=>{
          const target=await store.bundle(backgroundId,state.owner,true);
          backgroundResult={zip_bytes:fs.statSync(target).size,build_ms:performance.now()-backgroundStart};
          await delay(250);store.finishDownload(backgroundId,target);
        })();
      }else{
        state.job={id:randomUUID(),status:'QUEUED'};store.save(state);
        const jobs=new BatchJobs(store,{root:process.cwd()});jobs.enqueue(backgroundId);
        background=(async()=>{
          const deadline=performance.now()+240000;
          while(['QUEUED','RUNNING'].includes(state.job.status)&&performance.now()<deadline)await delay(100);
          if(state.job.status!=='COMPLETE')throw Error('Concurrent Batch failed '+state.job.status);
          const report=JSON.parse(fs.readFileSync(path.join(store.dir(backgroundId),'batch_result.json')));
          backgroundResult={status:state.job.status,elapsed_ms:performance.now()-backgroundStart,peak_commit:report.peak_private_commit_bytes};
        })();
      }
      background.catch(()=>{}); // Await the original promise after closing live capture.
    }
    if(mode!=='capture')worker.wake();
    if(n%10===9 && mode!=='capture'){
      const at=performance.now()-start;
      cursors.push({at,tracks:tracks.map(t=>{const m=worker.journal(id).mark(t.track_id);return {saved:t.bytes/4,processed:m?.processed||0,finalized:m?.finalized||0};})});
    }
  }
  live=false;
  tracks.forEach((t,i)=>store.close(id,t.track_id,emails[i],'socket'+i,{final_sample:seconds*rate,final_sequence:seconds*10}));
  if(mode!=='capture')worker.wake();
  const deadline=performance.now()+120000;
  while(worker.running&&performance.now()<deadline)await delay(50);
  const marks=mode==='capture'?[]:tracks.map(t=>worker.journal(id).mark(t.track_id));
  if(marks.some(m=>m?.status!=='FINALIZED'||m.processed!==seconds*rate))throw Error('Incomplete S01 coverage');
  const asr=rows.filter(r=>r.stage==='asr'),cost={};
  for(const r of asr)for(const [name,ms] of Object.entries(r.worker||{}))cost[name]=(cost[name]||0)+ms;
  const after=cpu();
  if(background)await background;
  console.log(JSON.stringify({label,mode,count,seconds,rate,signal,root,pressure,backgroundResult,warmup_ms,fixture:true,
    ack_ms:[.5,.95,.99].map(q=>percentile(ack,q)),loop_p99_ms:loop.percentile(99)/1e6,
    node_max_rss_kib:process.resourceUsage().maxRSS,cpu_core_busy:after.map((v,i)=>1-(v.idle-before[i].idle)/Math.max(1,Object.keys(v).reduce((s,k)=>s+v[k]-before[i][k],0))),
    stage_total_ms:cost,dispatch_ms:asr.reduce((s,r)=>s+r.dispatch_ms,0),first_dispatch_ms:asr[0]?.dispatch_ms,journal_ms:asr.reduce((s,r)=>s+r.journal_ms,0),
    first_partial_ms:(()=>{const e=events.find(e=>e.status==='PARTIAL');return e?e.ms+e.source_sample_end*1000/rate:null;})(),worker_cpu_ms:asr.at(-1)?.cpu,cursors,
    publication:Object.fromEntries(['PARTIAL','FINAL'].map(status=>{const v=events.filter(e=>e.status===status&&e.live);return [status,{n:v.length,p50_ms:percentile(v.map(e=>e.ms),.5),p95_ms:percentile(v.map(e=>e.ms),.95)}];})),
    marks,elapsed_ms:performance.now()-start,per_chunk:rows}));
}finally{loop.disable();worker.close();await store.closeWriters();store.closeIndexes();}
