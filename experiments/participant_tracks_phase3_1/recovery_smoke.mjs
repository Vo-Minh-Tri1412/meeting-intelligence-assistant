// Native S02 recovery from a technical speech fixture with a deliberately missing 100 ms.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {CaptureStore} from '../../apps/backend/multitrack/store.js';
const source=JSON.parse(fs.readFileSync('experiments/participant_tracks_phase3_1/private_evidence/technical_inputs/inputs.json')).tracks[0];
const input=fs.readFileSync(source.file),bytes=6400;
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mia-recovered-batch-'));
const id=randomUUID(),owner='operator@example.test',store=new CaptureStore(root),state=store.configure(id,owner,[owner]);
state.primaryCapture=true;
const track=store.start(id,owner,'fixture',{turn_id:randomUUID(),sample_rate:16000,channels:1,consent:true,source_settings:{fixture:true},format:'f32le-interleaved'});
for(let i=0;i<121;i++){
  if(i===60)continue;
  const n=i%60;
  const sequence=i<60?i:i-1;
  store.chunk(id,track.track_id,owner,'fixture',{sequence,first_sample:i*1600,pcm:input.subarray(n*bytes,(n+1)*bytes)});
}
store.close(id,track.track_id,owner,'fixture',{final_sample:121*1600,final_sequence:120});store.end(id,owner);store.finalize(id);
assert.deepEqual(track.recovery.gaps.map(x=>[x.start,x.end]),[[96000,97600]]);
const job=store.dir(id);
const result=spawnSync('py',['-X','utf8','experiments/participant_tracks_phase3/batch.py','--job-dir',job],{encoding:'utf8',windowsHide:true,env:{...process.env,VIRTUAL_ENV:process.env.MULTITRACK_RUNTIME_VENV}});
assert.equal(result.status,2,result.stdout+result.stderr);
const doc=JSON.parse(fs.readFileSync(path.join(job,track.track_id,'transcript.json')));
assert.equal(doc.status,'INCOMPLETE');assert.equal(doc.run_statuses.length,2);
assert.ok(doc.run_statuses.every(r=>r.status==='COMPLETE'));assert.ok(doc.segments.some(r=>r.source_start_sample>=97600));
assert.ok(doc.segments.every(r=>r.source_end_sample<=96000||r.source_start_sample>=97600));
state.job.status='ASR_BATCH_BLOCKED';store.save(state);
const zip=await store.bundle(id,owner);console.log(JSON.stringify({job,zip,gaps:track.recovery.gaps,runs:doc.run_statuses,segments:doc.segments.length}));
