import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {writeZip} from './zip.js';
import {projectEntries,projectReferences} from './zipReferences.js';
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const hash=b=>createHash('sha256').update(b).digest('hex');
const json=(p,x)=>{const t=p+'.tmp';fs.writeFileSync(t,JSON.stringify(x,null,2),{mode:0o600});const fd=fs.openSync(t,'r+');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(t,p);};
export class CaptureError extends Error {constructor(message,status=409){super(message);this.status=status;}}
export class CaptureStore {
  constructor(root,{maxMeetingBytes=512*1024**2,maxTotalBytes=2*1024**3,retentionMs=86400000}={}){
    this.root=path.resolve(root);fs.mkdirSync(this.root,{recursive:true,mode:0o700});this.maxMeetingBytes=maxMeetingBytes;this.maxTotalBytes=maxTotalBytes;this.retentionMs=retentionMs;this.cache=new Map();this.exportLocks=new Map();
    // Restart never resumes a possibly consumed capture/native session.
    for(const id of fs.readdirSync(this.root).filter(uuid)){
      let s=this.load(id);if(!s)continue;
      const frozen=path.join(this.dir(id),'input_manifest.json');
      if(s.phase!=='FINALIZED'&&!s.deleted&&fs.existsSync(frozen)){s=JSON.parse(fs.readFileSync(frozen));this.cache.set(id,s);this.save(s);}
      if(['OPEN','FINALIZING'].includes(s.phase)){s.phase='FINALIZING';for(const t of s.tracks){if(!t.closed)t.failure='SERVER_RESTART';}this.finalize(id);}
      if(s.job?.status==='RUNNING'||s.job?.status==='QUEUED'){s.job={...s.job,status:'BLOCKED_RESTART',error:'Worker completion uncertain; no automatic native replay'};this.save(s);}
    }
  }
  dir(id){if(!uuid(id))throw new CaptureError('Invalid meeting ID',400);return path.join(this.root,id);}
  load(id){if(this.cache.has(id))return this.cache.get(id);const p=path.join(this.dir(id),'state.json');if(!fs.existsSync(p))return null;const s=JSON.parse(fs.readFileSync(p));this.cache.set(id,s);return s;}
  required(id){const s=this.load(id);if(!s)throw new CaptureError('Pilot not configured',404);if(s.deleted)throw new CaptureError('Pilot recordings deleted',410);return s;}
  save(s){json(path.join(this.dir(s.meeting_id),'state.json'),s);}
  configure(id,owner,roster){
    if(!Array.isArray(roster)||roster.length<2||roster.length>6||new Set(roster).size!==roster.length||!roster.includes(owner)||roster.some(x=>typeof x!=='string'||!/^\S+@\S+\.\S+$/.test(x)||x.length>254))throw new CaptureError('Roster requires 2–6 unique account emails including owner',400);
    let s=this.load(id);if(s){if(s.owner!==owner||s.deleted||JSON.stringify(s.roster)!==JSON.stringify(roster))throw new CaptureError('Existing pilot roster is immutable');return s;}
    if(fs.readdirSync(this.root).filter(uuid).length>=32)throw new CaptureError('Pilot meeting capacity reached',429);
    fs.mkdirSync(this.dir(id),{mode:0o700});s={schema_version:'mia-capture-3',meeting_id:id,owner,roster,created_at:new Date().toISOString(),expires_at:Date.now()+this.retentionMs,phase:'OPEN',bytes:0,tracks:[],job:{status:'NOT_STARTED'},expected_participants:6};this.cache.set(id,s);this.save(s);return s;
  }
  authorize(id,email){const s=this.required(id);if(!s.roster.includes(email))throw new CaptureError('Not a pilot member',403);return s;}
  owner(id,email){const s=this.authorize(id,email);if(s.owner!==email)throw new CaptureError('Meeting owner required',403);return s;}
  track(id,tid){const s=this.required(id),t=s.tracks.find(x=>x.track_id===tid);if(!t)throw new CaptureError('Track not found',404);return [s,t];}
  start(id,email,socketId,request){
    const s=this.authorize(id,email);
    if(s.phase!=='OPEN')throw new CaptureError('Meeting no longer accepts recording sessions');
    if(request.consent!==true)throw new CaptureError('Explicit recording consent required',403);
    const rate=request.sample_rate,channels=request.channels;
    if(![8000,16000,22050,24000,32000,44100,48000,96000].includes(rate)||![1,2].includes(channels)||request.format!=='f32le-interleaved')throw new CaptureError('Unsupported capture format',400);
    if(!request.source_settings||JSON.stringify(request.source_settings).length>2048)throw new CaptureError('Capture source settings required',400);
    const epochs=s.tracks.filter(t=>t.participant_id===email);if(epochs.some(t=>!t.closed&&!t.failure)||epochs.length>=4)throw new CaptureError('Active track or epoch limit');
    const t={track_id:randomUUID(),participant_id:email,recording_epoch:epochs.length,socket_id:socketId,sample_rate:rate,channels,format:request.format,source_settings:request.source_settings,provenance:'CLIENT_LOCAL_GET_USER_MEDIA_AUDIOWORKLET_PCM_NOT_REMOTE_MIX',consent:{state:'GRANTED',server_received_at:new Date().toISOString(),session_account:email},created_at:new Date().toISOString(),chunks:[],bytes:0,clock:{status:'UNSYNCHRONIZED',anchors:[],projection:null,uncertainty_ns:null,rate_error_ppm:null},closed:false,failure:null};
    s.tracks.push(t);fs.mkdirSync(path.join(this.dir(id),t.track_id),{mode:0o700});this.save(s);return t;
  }
  bind(id,tid,email,socketId){const [s,t]=this.track(id,tid);this.authorize(id,email);if(t.participant_id!==email||t.socket_id!==socketId)throw new CaptureError('Unauthorized track/epoch reassignment',403);return [s,t];}
  chunk(id,tid,email,socketId,{sequence,first_sample,pcm}){
    const [s,t]=this.bind(id,tid,email,socketId);
    if(s.phase==='FINALIZED'||t.closed||t.failure)throw new CaptureError('Recording is closed/incomplete');
    if(!integer(sequence)||sequence>=18000||!integer(first_sample)||!Buffer.isBuffer(pcm)||!pcm.length||pcm.length%(4*t.channels)||pcm.length>t.sample_rate*t.channels*4)throw new CaptureError('Invalid bounded PCM chunk',400);
    for(let i=0;i<pcm.length;i+=4){const n=pcm.readFloatLE(i);if(!Number.isFinite(n)||Math.abs(n)>1)throw new CaptureError('Invalid PCM sample',400);}
    const count=pcm.length/(4*t.channels),digest=hash(pcm),old=t.chunks.find(c=>c.sequence===sequence);
    if(old){if(old.first_sample!==first_sample||old.sample_count!==count||old.sha256!==digest)throw new CaptureError('Conflicting chunk retry');return {...old,duplicate:true};}
    const contiguous=t.chunks.slice().sort((a,b)=>a.sequence-b.sequence);let next=0;while(contiguous.some(c=>c.sequence===next))next++;
    if(sequence>next+16||first_sample+count>t.sample_rate*900)throw new CaptureError('Reorder/duration bound exceeded');
    for(const c of t.chunks)if(Math.max(first_sample,c.first_sample)<Math.min(first_sample+count,c.first_sample+c.sample_count))throw new CaptureError('Overlapping source samples');
    if(s.bytes+pcm.length>this.maxMeetingBytes||[...this.cache.values()].reduce((n,x)=>n+x.bytes,0)+pcm.length>this.maxTotalBytes)throw new CaptureError('Capture storage quota',429);
    const name=`${sequence}.f32le`,p=path.join(this.dir(id),tid,name);fs.writeFileSync(p,pcm,{flag:'wx',mode:0o600});const fd=fs.openSync(p,'r+');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    const c={sequence,first_sample,sample_count:count,byte_count:pcm.length,sha256:digest,file:`${tid}/${name}`};t.chunks.push(c);t.bytes+=pcm.length;s.bytes+=pcm.length;this.save(s);return c;
  }
  anchor(id,tid,email,socketId,a){const [s,t]=this.bind(id,tid,email,socketId);if(s.phase==='FINALIZED'||t.closed||t.failure||t.clock.anchors.length>=64||!integer(a.source_sample)||typeof a.client_performance_ms!=='number'||!Number.isFinite(a.client_performance_ms)||a.source_sample>t.sample_rate*900)throw new CaptureError('Invalid clock anchor');t.clock.anchors.push({...a,server_received_ms:Date.now(),authority:'CLIENT_MONOTONIC_OBSERVATION_NOT_CLOCK_VALIDATION'});this.save(s);}
  close(id,tid,email,socketId,{final_sample,final_sequence,failure=null}){const [s,t]=this.bind(id,tid,email,socketId);if(t.closed){if(t.final_sample!==final_sample||t.final_sequence!==final_sequence)throw new CaptureError('Conflicting final flush');return t;}
    if(s.phase==='FINALIZED')throw new CaptureError('Finalized recording');if(!integer(final_sample)||!integer(final_sequence)||final_sample>t.sample_rate*900||final_sequence>18000)throw new CaptureError('Invalid EOF');t.closed=true;t.final_sample=final_sample;t.final_sequence=final_sequence;if(failure)t.failure=String(failure).slice(0,200);this.save(s);return t;}
  disconnect(socketId){for(const s of this.cache.values()){if(s.phase==='FINALIZED')continue;for(const t of s.tracks)if(t.socket_id===socketId&&!t.closed)t.failure='DISCONNECTED_BEFORE_FLUSH';this.save(s);}}
  end(id,email){const s=this.owner(id,email);if(s.phase==='OPEN'){s.phase='FINALIZING';s.flush_deadline=Date.now()+10000;this.save(s);}return s;}
  finalize(id){
    const s=this.required(id);if(s.phase==='FINALIZED')return s;if(s.phase!=='FINALIZING')throw new CaptureError('End Meeting required');
    for(const t of s.tracks){
      let cursor=0,seq=0;const issues=[];if(!t.closed)issues.push('MISSING_FINAL_FLUSH');if(t.failure)issues.push(t.failure);
      const chunks=t.chunks.slice().sort((a,b)=>a.sequence-b.sequence);const files=fs.readdirSync(path.join(this.dir(id),t.track_id));if(files.some(f=>f.endsWith('.f32le')&&!chunks.some(c=>c.file===`${t.track_id}/${f}`)))issues.push('ORPHAN_CHUNK_AFTER_INTERRUPTION');
      for(const c of chunks){const raw=fs.readFileSync(path.join(this.dir(id),c.file));if(hash(raw)!==c.sha256||raw.length!==c.byte_count)issues.push(`HASH_OR_SIZE_MISMATCH:${c.sequence}`);if(c.sequence!==seq||c.first_sample!==cursor)issues.push(`GAP_OR_ORDER:${seq}:${cursor}->${c.sequence}:${c.first_sample}`);seq=c.sequence+1;cursor=c.first_sample+c.sample_count;}
      if(cursor!==t.final_sample||seq!==t.final_sequence)issues.push('EOF_COVERAGE_MISMATCH');if(!cursor)issues.push('EMPTY_RECORDING');
      t.integrity={status:issues.length?'INCOMPLETE':'COMPLETE',issues,source_sample_count:cursor,accepted_sample_count:chunks.reduce((n,c)=>n+c.sample_count,0)};
      if(!issues.length){
        const p=path.join(this.dir(id),t.track_id,'original.wav'),h=Buffer.alloc(44),size=t.bytes;h.write('RIFF');h.writeUInt32LE(size+36,4);h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(3,20);h.writeUInt16LE(t.channels,22);h.writeUInt32LE(t.sample_rate,24);h.writeUInt32LE(t.sample_rate*t.channels*4,28);h.writeUInt16LE(t.channels*4,32);h.writeUInt16LE(32,34);h.write('data',36);h.writeUInt32LE(size,40);
        const temp=p+'.tmp';const fd=fs.openSync(temp,'w',0o600),digest=createHash('sha256');try{fs.writeSync(fd,h);digest.update(h);for(const c of chunks){const bytes=fs.readFileSync(path.join(this.dir(id),c.file));fs.writeSync(fd,bytes);digest.update(bytes);}fs.fsyncSync(fd);}finally{fs.closeSync(fd);}const sha256=digest.digest('hex');
        if(fs.existsSync(p)){if(hash(fs.readFileSync(p))!==sha256)throw new CaptureError('Existing original artifact conflict');fs.unlinkSync(temp);}else fs.renameSync(temp,p);
        t.audio={file:`${t.track_id}/original.wav`,sha256,sample_rate:t.sample_rate,channels:t.channels,sample_count:cursor,format:'WAV_IEEE_FLOAT32_ORIGINAL_CAPTURE'};
      }
    }
    s.phase='FINALIZED';s.finalized_at=new Date().toISOString();s.job={id:randomUUID(),status:'QUEUED'};
    // Frozen capture manifest never changes when ASR state changes.
    const frozenPath=path.join(this.dir(id),'input_manifest.json');
    if(fs.existsSync(frozenPath))throw new CaptureError('Frozen manifest already exists; operator recovery required');
    json(frozenPath,{...s,tracks:s.tracks.map(({socket_id,...t})=>t)});this.save(s);return s;
  }
  status(id,email){const s=this.authorize(id,email);return {meeting_id:id,phase:s.phase,owner:s.owner,roster:s.roster,expected_participants:6,job:s.job,sync_revision:s.sync_revision||0,sync_merge_revision:s.sync_merge_revision||0,expires_at:s.expires_at,tracks:s.tracks.map(t=>({track_id:t.track_id,participant_id:t.participant_id,recording_epoch:t.recording_epoch,status:t.integrity?.status||t.failure||(t.closed?'FLUSHED':'RECORDING'),sample_rate:t.sample_rate,sample_count:t.integrity?.source_sample_count||t.chunks.reduce((n,c)=>n+c.sample_count,0),sync_status:t.clock.status})),export_available:s.phase==='FINALIZED',result:s.job.status==='COMPLETE'?JSON.parse(fs.readFileSync(path.join(this.dir(id),'batch_result.json'))):null};}
  syncMerge(id){const s=this.required(id);if(!s.sync_merge_revision)return null;const p=path.join(this.dir(id),'synchronization',`merged-revision-${s.sync_merge_revision}.json`);return fs.existsSync(p)?JSON.parse(fs.readFileSync(p)):null;}
  report(id){
    const s=this.required(id),p=path.join(this.dir(id),'batch_result.json');
    const batch=fs.existsSync(p)?JSON.parse(fs.readFileSync(p)):null;
    const missing=s.roster.filter(p=>!s.tracks.some(t=>t.participant_id===p&&t.integrity?.status==='COMPLETE'));
    return {meeting_id:id,expected_participants:6,configured_participants:s.roster.length,valid_recording_count:s.tracks.filter(t=>t.audio).length,valid_participant_count:new Set(s.tracks.filter(t=>t.audio).map(t=>t.participant_id)).size,missing_participants:missing,unconfigured_expected_participants:6-s.roster.length,
      tracks:s.tracks.map(t=>({track_id:t.track_id,participant_id:t.participant_id,recording_epoch:t.recording_epoch,source_settings:t.source_settings,audio:t.audio||null,sample_rate:t.sample_rate,channels:t.channels,sample_count:t.integrity?.source_sample_count,integrity:t.integrity,synchronization:s.sync_clocks?.[t.track_id]||t.clock,processing:batch?.tracks.find(r=>r.track_id===t.track_id)||{status:s.job.status}})),
      processing:s.job,merge_status:this.syncMerge(id)?.status||batch?.merge_status||'NOT_AVAILABLE',speaker_attribution:'UNVERIFIED_MIC_OWNER_ONLY',full_workflow_ready:false};
  }
  async bundle(id,email){const s=this.owner(id,email);if(s.phase!=='FINALIZED')throw new CaptureError('Finalization pending');if(this.exportLocks.has(id))return this.exportLocks.get(id);
    const task=(async()=>{const jobSnapshot=structuredClone(s.job),reportSnapshot=this.report(id);const dir=this.dir(id),key=hash(Buffer.from('artifact-schema-3.2:'+JSON.stringify(jobSnapshot)+JSON.stringify([s.sync_revision||0,s.sync_merge_revision||0]))).slice(0,16),target=path.join(dir,`export-${key}.zip`);if(fs.existsSync(target))return target;
      const report=path.join(dir,`processing-${key}.json`);json(report,reportSnapshot);const entries=[{name:'input_manifest.json',file:path.join(dir,'input_manifest.json')},{name:'processing_report.json',file:report}];
      for(const t of s.tracks){for(const c of t.chunks)entries.push({name:`original_chunks/${c.file}`,file:path.join(dir,c.file)});if(t.audio)entries.push({name:`audio/${t.audio.file}`,file:path.join(dir,t.audio.file)});}
      const stable=!['QUEUED','RUNNING'].includes(jobSnapshot.status);
      for(const name of ['batch_result.json','native_transcripts.jsonl','merged_transcript.json','merged_transcript.txt']){
        const candidate=name.startsWith('merged_transcript.')&&s.sync_merge_revision?path.join(dir,'synchronization',`merged-revision-${s.sync_merge_revision}.${name.split('.').at(-1)}`):path.join(dir,name);
        if(stable&&fs.existsSync(candidate))entries.push({name,file:candidate});
      }
      const syncDir=path.join(dir,'synchronization');if(stable&&fs.existsSync(syncDir))for(const name of fs.readdirSync(syncDir).filter(n=>/^(revision-\d+\.json|merged-revision-\d+\.(json|txt))$/.test(n)))entries.push({name:`synchronization/${name}`,file:path.join(syncDir,name)});
      const result=path.join(dir,'batch_result.json');if(stable&&fs.existsSync(result)){const r=JSON.parse(fs.readFileSync(result));for(const t of r.tracks||[]){for(const name of [t.transcript_file,t.transcript_txt_file])if(name)entries.push({name,file:path.join(dir,name)});}}
      const projectionDir=fs.mkdtempSync(path.join(dir,'export-projection-'));
      try {
      await projectEntries(entries,projectionDir);
      const artifacts=[];for(const entry of entries){const digest=createHash('sha256');let bytes=0;for await(const b of fs.createReadStream(entry.file)){digest.update(b);bytes+=b.length;}artifacts.push({file:entry.name,sha256:digest.digest('hex'),bytes});}
      const artifactManifest=path.join(dir,`artifacts-${key}.json`);json(artifactManifest,{schema_version:'mia-artifacts-3.2',path_convention:'ZIP_ROOT_RELATIVE',meeting_id:id,capture_manifest:'input_manifest.json',frozen_internal_capture_manifest_sha256:hash(fs.readFileSync(path.join(dir,'input_manifest.json'))),processing_status:jobSnapshot,tracks:projectReferences(reportSnapshot.tracks),files:artifacts});entries.push({name:'artifact_manifest.json',file:artifactManifest});
      const zipTemp=target+`.tmp-${randomUUID()}`;
      try {await writeZip(zipTemp,entries);fs.renameSync(zipTemp,target);}
      finally {if(fs.existsSync(zipTemp))fs.unlinkSync(zipTemp);}
      return target;
      } finally {
        for(const name of fs.readdirSync(projectionDir))fs.unlinkSync(path.join(projectionDir,name));
        fs.rmdirSync(projectionDir);
      }})().finally(()=>this.exportLocks.delete(id));this.exportLocks.set(id,task);return task;
  }
  delete(id,email){const s=this.owner(id,email);if(s.phase!=='FINALIZED'||['RUNNING','QUEUED'].includes(s.job.status)||this.exportLocks.has(id))throw new CaptureError('Wait for capture/processing/export completion');const dir=this.dir(id);if(path.dirname(fs.realpathSync(dir))!==fs.realpathSync(this.root))throw new CaptureError('Storage escaped root');for(const name of fs.readdirSync(dir)){const p=path.join(dir,name);if(fs.lstatSync(p).isSymbolicLink())throw new CaptureError('Unexpected storage symlink');}fs.rmSync(dir,{recursive:true});fs.mkdirSync(dir,{mode:0o700});const tombstone={meeting_id:id,owner:s.owner,roster:s.roster,deleted:true,bytes:0,phase:'DELETED',deleted_at:new Date().toISOString()};this.cache.set(id,tombstone);this.save(tombstone);}
  expire(){for(const s of this.cache.values()){
    if(s.deleted||s.expires_at>=Date.now())continue;
    if(['OPEN','FINALIZING'].includes(s.phase)){s.phase='FINALIZING';for(const t of s.tracks)if(!t.closed)t.failure='RETENTION_EXPIRED_BEFORE_FINAL_FLUSH';this.finalize(s.meeting_id);s.job={...s.job,status:'NOT_RUN_RETENTION_EXPIRED'};this.save(s);}
    if(s.phase==='FINALIZED'&&!['RUNNING','QUEUED'].includes(s.job.status)&&!this.exportLocks.has(s.meeting_id))this.delete(s.meeting_id,s.owner);
  }}
}
