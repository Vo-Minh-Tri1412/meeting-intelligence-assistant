// ZIP-root-relative references. Frozen internal capture metadata remains in a namespaced snapshot.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
const audioKeys=new Set(['audio_source','audio']);
export function projectReferences(value,key=''){
  if(Array.isArray(value))return value.map(x=>projectReferences(x,key));
  if(value&&typeof value==='object'){
    const result={};for(const [k,v]of Object.entries(value)){
      if(k==='file'&&typeof v==='string')result[k]=audioKeys.has(key)&&!v.includes('/recovered-')?`audio/${v}`:key==='chunks'?`original_chunks/${v}`:v;
      else result[k]=projectReferences(v,k);
    }
    if(result.native_result&&result.individual_transcript&&!result.raw_s02_reference){
      result.raw_s02_reference={file:'native_transcripts.jsonl',track_id:result.track_id,source_segment_id:result.source_segment_id};
    }
    return result;
  }return value;
}
export function assertZipPath(name){if(typeof name!=='string'||name.startsWith('/')||name.includes('\\')||name.split('/').includes('..')||/^[A-Za-z]:/.test(name))throw Error('Invalid ZIP-root reference');return name;}
export async function projectEntries(entries,folder){
  for(const [index,e]of entries.entries()){
    assertZipPath(e.name);
    if(!/\.jsonl?$/.test(e.name))continue;
    const target=path.join(folder,`${index}.json`);
    if(e.name.endsWith('.jsonl')){
      const out=fs.openSync(target,'wx',0o600);
      try{for await(const line of readline.createInterface({input:fs.createReadStream(e.file),crlfDelay:Infinity})){if(line.trim())fs.writeSync(out,JSON.stringify(projectReferences(JSON.parse(line)))+'\n');}}finally{fs.closeSync(out);}
    }else{
      const doc=projectReferences(JSON.parse(fs.readFileSync(e.file,'utf8')));
      if(e.name==='input_manifest.json'){doc.export_path_convention='ZIP_ROOT_RELATIVE';doc.capture_snapshot_note='job=QUEUED records capture finalization time, not current processing state; see processing_report.json';}
      fs.writeFileSync(target,JSON.stringify(doc,null,2),{flag:'wx',mode:0o600});
    }
    e.file=target;
  }
}
