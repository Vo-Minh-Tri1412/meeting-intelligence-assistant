// Paced technical replay through the production store and worker. No physical microphone or network.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {CaptureStore} from '../../apps/backend/multitrack/store.js';
import {StreamingWorker} from '../../apps/backend/multitrack/streaming.js';

const base=path.resolve('experiments/participant_tracks_phase3_1/private_evidence/native_socket_smoke-1794951438130/capture/812204f7-bbe1-4dfe-bb3c-d3b4b424ffed');
const manifest=JSON.parse(fs.readFileSync(path.join(base,'input_manifest.json')));
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mia-s01-smoke-'));
const store=new CaptureStore(root),worker=new StreamingWorker(store,process.cwd());
const count=Number(process.argv[2]||2);
const roster=manifest.roster.slice(0,count),id=randomUUID();
store.configure(id,roster[0],roster);
const sources=manifest.tracks.slice(0,count).map((source,i)=>{
  const track=store.start(id,roster[i],'fixture'+i,{turn_id:randomUUID(),consent:true,channels:1,sample_rate:16000,format:'f32le-interleaved',source_settings:{fixture:true}});
  worker.add(id,track);return {track,source};
});
const frames=Number(process.argv[3]||60);
const started=performance.now(),published=new Set(),lags=[];
try{
  for(let seq=0;seq<frames;seq++){
    await delay(Math.max(0,started+(seq+1)*100-performance.now()));
    for(const [i,{track,source}] of sources.entries()){
      const c=source.chunks.find(c=>c.sequence===seq%60);
      store.chunk(id,track.track_id,roster[i],'fixture'+i,{sequence:seq,first_sample:seq*1600,pcm:fs.readFileSync(path.join(base,c.file))});
    }
    worker.wake();
    for(const row of worker.journal(id).db.prepare('SELECT id,row FROM events').all()){
      if(!published.has(row.id)){published.add(row.id);lags.push(performance.now()-started-JSON.parse(row.row).source_sample_end/16);}
    }
  }
  for(const [i,{track}]of sources.entries())store.close(id,track.track_id,roster[i],'fixture'+i,{final_sample:frames*1600,final_sequence:frames});
  worker.wake();
  while(worker.running && performance.now()-started<frames*100+120000)await delay(100);
  const journal=worker.journal(id);
  const progress=sources.map(({track})=>journal.mark(track.track_id));
  const rows=journal.db.prepare('SELECT track,status,count(*) AS n FROM events GROUP BY track,status').all();
  console.log(JSON.stringify({fixture:true,root,count,progress,rows,live_observations:lags.length,observed_p50_ms:lags.sort((a,b)=>a-b)[Math.floor(lags.length*0.5)],observed_p95_ms:lags[Math.floor(lags.length*0.95)],observed_max_delay_ms:lags.length?Math.max(...lags):null,elapsed_ms:performance.now()-started}));
  if(progress.some(x=>x?.status!=='FINALIZED'||x.processed!==frames*1600)||!rows.length)process.exitCode=1;
}finally{worker.close();}
