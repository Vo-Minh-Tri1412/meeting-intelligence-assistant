// Trusted local operator only. Stop the pilot before opening its store offline.
import fs from 'node:fs';
import path from 'node:path';
import {CaptureStore} from '../../apps/backend/multitrack/store.js';
import {archiveTrack} from '../../apps/backend/multitrack/archive.js';
import {ownCaptureRoot} from '../../apps/backend/multitrack/storeOwner.js';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const [action,root,id,argument]=process.argv.slice(2);
if(!['shadow','publish','backup','cleanup-scratch'].includes(action)||!root||!id||(!argument&&action!=='cleanup-scratch')||!fs.statSync(root).isDirectory())throw Error('Expected shadow|publish|backup EXISTING_ROOT MEETING TRACK_OR_NEW_PRIVATE_DEST');
const release=ownCaptureRoot(root);
let store;
try{
  store=new CaptureStore(root,{sealedMaintenance:true});
  const state=store.required(id);
  if(state.phase!=='FINALIZED'||state.tracks.some(t=>!t.storage))throw Error('Only sealed segmented recordings supported');
  const py=process.env.MULTITRACK_PY_LAUNCHER||(process.platform==='win32'?'py':'python3');
  if(action==='cleanup-scratch'){
    const result=spawnSync(py,['-X','utf8','-c',
      'from pathlib import Path; import sys; from experiments.participant_tracks_phase3_1.batch_source import clean_interrupted_scratch; print(clean_interrupted_scratch(Path(sys.argv[1])))',store.dir(id)],{windowsHide:true,stdio:'inherit'});
    if(result.status!==0)throw Error('Scratch cleanup failed');
  }else if(action==='backup'){
    const script=fileURLToPath(new URL('./storage_backup.py',import.meta.url));
    const result=spawnSync(py,['-X','utf8',script,'backup',store.dir(id),path.resolve(argument)],{windowsHide:true,stdio:'inherit'});
    if(result.status!==0)throw Error('Backup failed');
  }else{
    const result=await archiveTrack(store,id,argument,{publish:action==='publish',bytesPerSecond:Number(process.env.MULTITRACK_ARCHIVE_BYTES_PER_SECOND||4000000),cpuShare:Number(process.env.MULTITRACK_ARCHIVE_CPU_SHARE||.5)});
    console.log(JSON.stringify(result));
  }
}finally{store?.closeIndexes();release();}
