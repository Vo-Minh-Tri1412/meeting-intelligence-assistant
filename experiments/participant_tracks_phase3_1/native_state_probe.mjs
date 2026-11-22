// Native failure and graph-gap replay on disposable recordings with identical input on each pass.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {CaptureStore} from '../../apps/backend/multitrack/store.js';
import {StreamingWorker} from '../../apps/backend/multitrack/streaming.js';

const fixture=JSON.parse(fs.readFileSync(new URL('./private_evidence/technical_inputs/inputs.json',import.meta.url))).tracks[0];
const bytes=fs.readFileSync(fixture.file);
async function trial(inject){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mia-native-state-')),store=new CaptureStore(root,{segmentSeconds:1});
  const id=randomUUID(),user='fixture@local.test',s=store.configure(id,user,[user]);s.primaryCapture=true;
  const t=store.start(id,user,'s',{turn_id:randomUUID(),sample_rate:16000,channels:1,consent:true,format:'f32le-interleaved',source_settings:{fixture:true}});
  const w=new StreamingWorker(store,process.cwd());w.add(id,t);
  const wait=async()=>{const deadline=performance.now()+120000;while(w.running&&performance.now()<deadline)await delay(20);if(w.running)throw Error('Native recovery deadline');};
  const gapStart=6*16000,gapEnd=gapStart+1600;
  try{
    for(let seq=0;seq<120;seq++){
      const first=seq*1600+(seq>=60?1600:0);
      await store.persistChunk(id,t.track_id,user,'s',{sequence:seq,first_sample:first,graph_frame:first+512,pcm:bytes.subarray(seq*6400,(seq+1)*6400)},()=>{});
      if(seq===35&&inject){
        const journal=w.journal(id);if(!journal.mark(t.track_id)?.seq)throw Error('Missing pre-crash progress');
        const child=w.child,exit=new Promise(ok=>child.once('exit',ok));
        if(process.platform==='win32'){
          const stopped=spawnSync('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true});
          if(stopped.status!==0)throw Error('Could not terminate the fixture worker tree');
        }else child.kill('SIGKILL');
        await exit;
      }
      w.wake();await wait();
    }
    await store.releaseWriter(t.track_id);store.close(id,t.track_id,user,'s',{final_sequence:120,final_sample:193600});
    w.wake();await wait();store.end(id,user);store.finalize(id);
    const journal=w.journal(id),mark=journal.mark(t.track_id);
    const events=journal.db.prepare('SELECT row FROM events ORDER BY id').all().map(e=>JSON.parse(e.row)).map(r=>[r.segment_id.slice(t.track_id.length),r.revision,r.status,r.text,r.source_sample_start,r.source_sample_end,r.disposition]);
    if(mark.status!=='INCOMPLETE'||mark.processed!==193600||mark.finalized!==gapStart||!events.length||
      events.some(r=>r[4]<gapEnd&&r[5]>gapStart)||!events.some(r=>r[4]>=gapEnd))throw Error('Gap or coverage mismatch');
    return {events,mark,root,gaps:t.recovery.gaps,raw_bytes:t.bytes,restarted:w.restarted??false};
  }finally{w.close();await store.closeWriters();store.closeIndexes();}
}
const normal=await trial(false),retry=await trial(true);
if(!retry.restarted||JSON.stringify(normal.events)!==JSON.stringify(retry.events))throw Error('Native recovery changed journal history');
console.log(JSON.stringify({verified:true,identical_revisions:normal.events.length,finals:normal.events.filter(r=>r[2]==='FINAL').length,
  raw_bytes:retry.raw_bytes,gaps:retry.gaps,progress:retry.mark,worker_restarted:retry.restarted,root:retry.root}));
