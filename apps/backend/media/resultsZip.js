import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {writeZip} from '../multitrack/zip.js';
import {MediaError} from './jobs.js';

// Imported/legacy recordings have their own result shape. No pilot track or sync claims.
export async function sendMediaResults(res,jobs,document,state) {
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'mia-media-results-'));
  const entries=[];
  const directory=jobs.directory(document.id);
  function existing(name,fileName) {
    if(typeof fileName!=='string' || !fileName || path.basename(fileName)!==fileName) return;
    const file=path.join(directory,fileName);
    if(fs.statSync(file,{throwIfNoEntry:false})?.isFile()) entries.push({name,file});
  }
  function generated(name,content) {
    const file=path.join(temporary,name);
    fs.writeFileSync(file,content,{flag:'wx'});
    entries.push({name,file});
  }
  try {
    existing('original/'+path.basename(document.sourceFile||'source'),document.sourceFile);
    for(const [index,track] of (document.speakerTracks||[]).entries()) {
      if(typeof track.file==='string') existing(`original/track-${index+1}-${path.basename(track.file)}`,track.file);
    }
    const result=jobs.read(document.id,'result.json');
    if(result) {
      existing('result.json','result.json');
      if(Array.isArray(result.transcripts)) {
        generated('transcript.json',JSON.stringify(result.transcripts,null,2));
        generated('transcript.txt',result.transcripts.map(row=>`[${row.start_ms}–${row.end_ms} ms] ${row.text}`).join('\n'));
      }
    }
    generated('manifest.json',JSON.stringify({media_id:document.id,workflow:'LEGACY_MEDIA',original_file_count:entries.filter(e=>e.name.startsWith('original/')).length,files:entries.map(e=>e.name)},null,2));
    generated('processing_report.json',JSON.stringify({media_id:document.id,status:state.status,asr:state.status==='failed'?'BLOCKED':Array.isArray(result?.transcripts)?'AVAILABLE':'NOT_AVAILABLE',timeline:'NOT_APPLICABLE_LEGACY_MEDIA',error:state.errorMessage},null,2));
    if(entries.reduce((bytes,entry)=>bytes+fs.statSync(entry.file).size+92+2*Buffer.byteLength(entry.name),22)>0xffffffff) {
      throw new MediaError(413,'Available files exceed the ZIP download size limit.');
    }
    const zip=path.join(temporary,'results.zip');
    await writeZip(zip,entries);
    res.set('Cache-Control','private, no-store');
    await new Promise((resolve,reject)=>res.download(zip,`mia-results-${document.id}.zip`,error=>error?reject(error):resolve()));
  } finally {
    for(const name of fs.readdirSync(temporary))fs.unlinkSync(path.join(temporary,name));
    fs.rmdirSync(temporary);
  }
}
