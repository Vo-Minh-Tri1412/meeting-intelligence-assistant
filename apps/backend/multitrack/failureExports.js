import fs from 'node:fs';
import path from 'node:path';
// A dead native process cannot write its own report. Explicit unavailable records,
// never invented transcript text. Any already committed individual result is preserved.
export function failureExports(store,id,error){
  const s=store.required(id),dir=store.dir(id),tracks=[];
  for(const t of s.tracks){const filename=`${t.track_id}/transcript.json`,txt=`${t.track_id}/transcript.txt`,target=path.join(dir,filename);
    if(!fs.existsSync(target)){
      const d={schema_version:'mia-capture-3',meeting_id:id,participant_id:t.participant_id,track_id:t.track_id,recording_epoch:t.recording_epoch,audio_source:t.audio||null,status:'NOT_AVAILABLE',error,segments:[],note:'Native worker did not commit an individual transcript. Partial native JSONL, if present, is retained separately.'};
      fs.writeFileSync(target,JSON.stringify(d,null,2),{flag:'wx',mode:0o600});
      fs.writeFileSync(path.join(dir,txt),`Status: NOT_AVAILABLE\nMeeting: ${id}\nTrack: ${t.track_id}\nError: ${error}\nNo transcript fabricated.\n`,{flag:'wx',mode:0o600});
    }
    const doc=JSON.parse(fs.readFileSync(target));tracks.push({track_id:t.track_id,status:doc.status,transcript_file:filename,transcript_txt_file:txt,error:doc.error});
  }
  const merged=path.join(dir,'merged_transcript.json');if(!fs.existsSync(merged)){
    fs.writeFileSync(merged,JSON.stringify({schema_version:'mia-capture-3',meeting_id:id,status:'BLOCKED_NATIVE_WORKER_FAILURE',segments:[],unsynchronized_segments:[],error,note:'No successful merge claimed; inspect available individual/native outputs.'},null,2),{flag:'wx',mode:0o600});
    fs.writeFileSync(path.join(dir,'merged_transcript.txt'),`Status: BLOCKED_NATIVE_WORKER_FAILURE\nMeeting: ${id}\nError: ${error}\n`,{flag:'wx',mode:0o600});
  }
  const result={meeting_id:id,status:'FAILED',error,tracks,merge_status:'BLOCKED_NATIVE_WORKER_FAILURE'};fs.writeFileSync(path.join(dir,'batch_result.json'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600});return result;
}
