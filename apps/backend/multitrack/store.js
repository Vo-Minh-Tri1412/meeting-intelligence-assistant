import fs from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {sealTrack} from './sealTrack.js';
import {SegmentIndex} from './segmentIndex.js';
import {loadGeneration,readChunkAsync,wavHeader,wavStream} from './sourceReader.js';
import {writeZip} from './zip.js';
import {projectEntries,projectReferences} from './zipReferences.js';
import {recoverRuns} from './recovery.js';
import {displayGroups} from './displayGroups.js';
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const hash=b=>createHash('sha256').update(b).digest('hex');
const renameWait=new Int32Array(new SharedArrayBuffer(4));
function json(p,value){
  const temp=p+'.tmp',fd=fs.openSync(temp,'w',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  for(let attempt=0;;attempt++){
    try{fs.renameSync(temp,p);return;}
    catch(error){
      if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(error.code)||attempt>=4)throw error;
      // Windows sharing violations can be transient. Retry publication of the already-synced file.
      Atomics.wait(renameWait,0,0,4*2**attempt);
    }
  }
}
export class CaptureError extends Error {constructor(message,status=409){super(message);this.status=status;}}
export class CaptureStore {
  constructor(root,{maxMeetingBytes=512*1024**2,maxTotalBytes=2*1024**3,retentionMs=86400000,preserveLegacy=false,segmentSeconds=Number(process.env.MULTITRACK_SEGMENT_SECONDS||45),minFreeBytes=Number(process.env.MULTITRACK_MIN_FREE_BYTES??67108864),sealedMaintenance=false,segmentPrimary=true}={}){
    if(![maxMeetingBytes,maxTotalBytes].every(n=>Number.isSafeInteger(n)&&n>0)||maxMeetingBytes>maxTotalBytes)throw Error('Invalid capture quota');
    if(!Number.isFinite(segmentSeconds)||segmentSeconds<1||segmentSeconds>120||!Number.isSafeInteger(minFreeBytes)||minFreeBytes<0)throw Error('Invalid segment/headroom limit');
    this.derivativeBudget=Number(process.env.MULTITRACK_DERIVATIVE_BYTES||maxTotalBytes*3);
    this.reserveSeconds=Number(process.env.MULTITRACK_RESERVE_SECONDS||30);
    if(!Number.isSafeInteger(this.derivativeBudget)||this.derivativeBudget<1||!Number.isFinite(this.reserveSeconds)||this.reserveSeconds<0)throw Error('Invalid derivative budget');
    this.maxIndexBytes=Number(process.env.MULTITRACK_INDEX_BYTES_PER_TRACK||128*1024**2);
    if(!Number.isSafeInteger(this.maxIndexBytes)||this.maxIndexBytes<65536)throw Error('Invalid epoch index budget');
    this.exportRate=Number(process.env.MULTITRACK_EXPORT_BYTES_PER_SECOND||4000000);
    this.ackPressureMs=Number(process.env.MULTITRACK_ACK_PRESSURE_MS||25);
    if(!(Number.isSafeInteger(this.exportRate)&&this.exportRate>0&&Number.isFinite(this.ackPressureMs)&&this.ackPressureMs>0))throw Error('Invalid export pacing budget');
    this.derived=new Map();this.segmentPrimary=segmentPrimary;this.segmentSeconds=segmentSeconds;this.minFreeBytes=minFreeBytes;this.readers=new Map();
    this.root=path.resolve(root);fs.mkdirSync(this.root,{recursive:true,mode:0o700});this.maxMeetingBytes=maxMeetingBytes;this.maxTotalBytes=maxTotalBytes;this.retentionMs=retentionMs;this.preserveLegacy=preserveLegacy;this.cache=new Map();this.unavailable=new Set();this.unavailableBytes=0;this.restartIds=new Set();this.exportLocks=new Map();
    // Maintenance never reconciles or finalizes historic meetings.
    if(sealedMaintenance){
      for(const id of fs.readdirSync(this.root).filter(uuid)){
        const state=JSON.parse(fs.readFileSync(path.join(this.dir(id),'state.json')));
        if(['OPEN','FINALIZING'].includes(state.phase)||['RUNNING','QUEUED'].includes(state.job?.status))
          throw Error('Maintenance requires a quiescent capture root');
      }
      return;
    }
    // Restart never resumes a possibly consumed capture/native session.
    for(const id of fs.readdirSync(this.root).filter(uuid)){
      let s;try{s=this.load(id);}catch{this.unavailable.add(id);this.unavailableBytes+=this.unindexedFootprint(this.dir(id));process.emitWarning('Capture manifest or source index unavailable for '+id);continue;}
      if(!s||this.preserveLegacy&&!s.primaryCapture)continue;
      if(s.primaryCapture)this.restartIds.add(id);
      if(s.phase==='FINALIZED'&&!s.recovery_hold&&!s.audit_hold)for(const token of [...(s.temporary_exports||[])])this.releaseExport(s,token);
      const frozen=path.join(this.dir(id),'input_manifest.json');
      if(s.phase!=='FINALIZED'&&!s.deleted&&fs.existsSync(frozen)){for(const t of s.tracks)if(t.storage)t.chunks.close();s=JSON.parse(fs.readFileSync(frozen));for(const t of s.tracks)if(t.storage)this.openIndex(id,t,true);this.cache.set(id,s);this.save(s);}
      if(['OPEN','FINALIZING'].includes(s.phase)){s.phase='FINALIZING';for(const turn of s.turns||[])if(!turn.endedAt)Object.assign(turn,{endedAt:Date.now(),reason:'SERVER_RESTART'});for(const t of s.tracks){if(!t.closed)t.failure='SERVER_RESTART';}this.finalize(id);}
      if(s.job?.status==='RUNNING'||s.job?.status==='QUEUED'){s.job={...s.job,status:'BLOCKED_RESTART',error:'Worker completion uncertain; no automatic native replay'};this.save(s);}
    }
  }
  unindexedFootprint(folder){
    try{return fs.readdirSync(folder,{withFileTypes:true}).reduce((sum,e)=>{
      const p=path.join(folder,e.name);
      return sum+(e.isDirectory()?this.unindexedFootprint(p):e.isFile()?fs.statSync(p).size:this.maxTotalBytes);
    },0);}catch{return this.maxTotalBytes;}
  }
  dir(id){if(!uuid(id))throw new CaptureError('Invalid meeting ID',400);return path.join(this.root,id);}
  load(id){if(this.unavailable.has(id))throw new CaptureError('Capture source index unavailable; restore required',503);if(this.cache.has(id))return this.cache.get(id);const p=path.join(this.dir(id),'state.json');if(!fs.existsSync(p))return null;const s=JSON.parse(fs.readFileSync(p));
    for(const t of s.tracks||[]) if(t.ledger) {
      if(t.storage==='segmented-v1'){this.openIndex(id,t,true);if(s.phase==='FINALIZED'&&t.bytes!==t.chunks.bytes)throw new CaptureError('Frozen source index mismatch');t.bytes=t.chunks.bytes;continue;}
      const ledgerPath=path.join(this.dir(id),t.track_id,'chunks.jsonl');
      t.chunks=[];
      if(fs.existsSync(ledgerPath)){
        const lines=fs.readFileSync(ledgerPath,'utf8').split('\n');
        for(const line of lines.slice(0,-1)) t.chunks.push(JSON.parse(line));
        if(lines.at(-1)) t.failure='INTERRUPTED_LEDGER_APPEND';
      }
      t.bytes=t.chunks.reduce((sum,c)=>sum+c.byte_count,0);
    }
    s.bytes=(s.tracks||[]).reduce((sum,t)=>sum+t.bytes,0);
    this.cache.set(id,s);return s;}
  required(id){const s=this.load(id);if(!s)throw new CaptureError('Pilot not configured',404);if(s.deleted)throw new CaptureError('Pilot recordings deleted',410);return s;}
  save(s){json(path.join(this.dir(s.meeting_id),'state.json'),{...s,tracks:s.tracks?.map(t=>t.ledger?{...t,chunks:undefined}:t)});}
  configure(id,owner,roster){
    if(!Array.isArray(roster)||roster.length<1||new Set(roster).size!==roster.length||!roster.includes(owner)||roster.some(x=>typeof x!=='string'||!/^\S+@\S+\.\S+$/.test(x)||x.length>254))throw new CaptureError('Roster requires unique account emails including owner',400);
    let s=this.load(id);if(s){if(s.owner!==owner||s.deleted||JSON.stringify(s.roster)!==JSON.stringify(roster))throw new CaptureError('Existing pilot roster is immutable');return s;}
    if([...this.cache.values()].filter(x=>['OPEN','FINALIZING'].includes(x.phase)).length>=32)throw new CaptureError('Concurrent capture meeting capacity reached',429);
    fs.mkdirSync(this.dir(id),{mode:0o700});s={schema_version:'mia-capture-3',meeting_id:id,owner,roster,created_at:new Date().toISOString(),expires_at:Date.now()+this.retentionMs,phase:'OPEN',bytes:0,tracks:[],job:{status:'NOT_STARTED'},expected_participants:roster.length};this.cache.set(id,s);this.save(s);return s;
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
    const epochs=s.tracks.filter(t=>t.participant_id===email);if(epochs.some(t=>!t.closed&&!t.failure))throw new CaptureError('A capture for this microphone is already active');
    const t={ledger:true,track_id:randomUUID(),turn_id:request.turn_id??null,participant_id:email,recording_epoch:epochs.length,socket_id:socketId,sample_rate:rate,channels,format:request.format,source_settings:request.source_settings,provenance:'CLIENT_LOCAL_GET_USER_MEDIA_AUDIOWORKLET_PCM_NOT_REMOTE_MIX',consent:{state:'GRANTED',server_received_at:new Date().toISOString(),session_account:email},created_at:new Date().toISOString(),chunks:[],bytes:0,clock:{status:'UNSYNCHRONIZED',anchors:[],projection:null,uncertainty_ns:null,rate_error_ppm:null},closed:false,failure:null};
    if(!s.recording_started_at)s.recording_started_at=t.created_at;
    s.tracks.push(t);fs.mkdirSync(path.join(this.dir(id),t.track_id),{mode:0o700});
    if(s.primaryCapture&&this.segmentPrimary){t.storage='segmented-v1';t.segment_seconds=this.segmentSeconds;this.openIndex(id,t);}
    this.save(s);return t;
  }
  bind(id,tid,email,socketId){const [s,t]=this.track(id,tid);this.authorize(id,email);if(t.participant_id!==email||t.socket_id!==socketId)throw new CaptureError('Unauthorized track/epoch reassignment',403);return [s,t];}
  openIndex(id,track,readonly=false){
    track.chunks=new SegmentIndex(this.dir(id),track,readonly);
    loadGeneration(this.dir(id),track);
  }
  pin(id,tid){
    const [,track]=this.track(id,tid);
    this.readers.set(id,(this.readers.get(id)||0)+1);
    let open=true;
    return {track,generation:track.archive_generation??null,release:()=>{
      if(open){open=false;const n=this.readers.get(id)-1;if(n)this.readers.set(id,n);else this.readers.delete(id);}
    }};
  }
  capacity(state){
    const disk=fs.statfsSync(this.root);
    const total=[...this.cache.values()].reduce((n,s)=>n+s.bytes,this.unavailableBytes);
    const rate=s=>s.tracks.filter(t=>!t.closed&&!t.failure&&s.phase!=='FINALIZED').reduce((n,t)=>n+t.channels*t.sample_rate*4,0);
    const reserved=[...(this.reserved?.values()||[])].reduce((a,b)=>a+b,0);
    const derived=[...this.derived.values()].reduce((a,b)=>a+b,0);
    const free=disk.bavail*disk.bsize,globalRate=[...this.cache.values()].reduce((n,s)=>n+rate(s),0);
    const volumeRemaining=free-this.minFreeBytes-reserved-derived;
    const localRemaining=this.maxMeetingBytes-state.bytes-(this.reserved?.get(state.meeting_id)||0);
    const globalRemaining=Math.min(this.maxTotalBytes-total-reserved,volumeRemaining);
    const remaining=Math.min(globalRate?globalRemaining/globalRate:Infinity,rate(state)?localRemaining/rate(state):Infinity);
    return {level:Math.min(globalRemaining,localRemaining)<=0?'EXHAUSTED':remaining<this.reserveSeconds?'LOW':'AVAILABLE',
      active_bytes_per_second:rate(state),free_volume_bytes:free,source_remaining_bytes:Math.max(0,Math.min(localRemaining,globalRemaining)),
      derivative_reserved_bytes:derived,remaining_seconds:Number.isFinite(remaining)?Math.max(0,remaining):null,
      available_derivative_bytes:Math.max(0,Math.min(this.derivativeBudget-derived,volumeRemaining-globalRate*this.reserveSeconds))};
  }
  reserveDerivative(id,key,bytes){
    if(this.derived.has(key)||!Number.isSafeInteger(bytes)||bytes<1||bytes>this.capacity(this.required(id)).available_derivative_bytes)
      throw new CaptureError('Insufficient derivative/capture headroom',507);
    this.derived.set(key,bytes);
    return ()=>this.derived.delete(key);
  }
  chunkIndex(track){
    if(track.storage==='segmented-v1')return track.chunks;
    this.indices??=new WeakMap();
    if(!this.indices.has(track)){
      const bySeq=new Map(track.chunks.map(c=>[c.sequence,c]));
      let next=0;while(bySeq.has(next))next++;
      this.indices.set(track,{bySeq,next,highEnd:track.chunks.reduce((m,c)=>Math.max(m,c.first_sample+c.sample_count),0)});
    }
    return this.indices.get(track);
  }
  prepareChunk(id,tid,email,socketId,{sequence,first_sample,graph_frame,pcm}){
    const [s,t]=this.bind(id,tid,email,socketId);
    if(s.phase==='FINALIZED'||t.closed||t.failure)throw new CaptureError('Recording is closed/incomplete');
    if(!integer(sequence)||!integer(first_sample)||!Buffer.isBuffer(pcm)||!pcm.length||pcm.length%(4*t.channels)||pcm.length>t.sample_rate*t.channels*4)throw new CaptureError('Invalid bounded PCM chunk',400);
    for(let i=0;i<pcm.length;i+=4){const n=pcm.readFloatLE(i);if(!Number.isFinite(n)||Math.abs(n)>1)throw new CaptureError('Invalid PCM sample',400);}
    const count=pcm.length/(4*t.channels),digest=hash(pcm),index=this.chunkIndex(t),old=index.bySeq.get(sequence);
    if(old){if((old.graph_frame??null)!==(graph_frame??null)||old.first_sample!==first_sample||old.sample_count!==count||old.sha256!==digest)throw new CaptureError('Conflicting chunk retry');return {duplicate:{...old,duplicate:true}};}
    if(sequence>index.next+16||(!t.storage&&sequence>=100000)||!Number.isSafeInteger(first_sample+count))throw new CaptureError('Reorder/duration bound exceeded');
    if(graph_frame!=null&&(!integer(graph_frame)||graph_frame<first_sample))throw new CaptureError('Invalid graph frame');
    if(graph_frame!=null&&index.graphOrigin!=null&&graph_frame-first_sample!==index.graphOrigin)throw new CaptureError('Graph discontinuity');
    if(sequence!==index.next || first_sample<index.highEnd)for(const c of (t.storage?index.range(first_sample,first_sample+count):index.bySeq.values())){ if(Math.max(first_sample,c.first_sample)<Math.min(first_sample+count,c.first_sample+c.sample_count))throw new CaptureError('Overlapping source samples'); }
    if((!t.storage&&t.bytes+pcm.length>0xffffffff-36)||s.bytes+(this.reserved?.get(id)||0)+pcm.length>this.maxMeetingBytes||[...this.cache.values()].reduce((n,x)=>n+x.bytes+(this.reserved?.get(x.meeting_id)||0),this.unavailableBytes)+pcm.length>this.maxTotalBytes)throw new CaptureError('Capture storage quota',429);
    if(t.storage){
      if(index.length%64===0&&index.allocatedBytes()+65536>this.maxIndexBytes)throw new CaptureError('Epoch source index budget exhausted',507);
      const disk=fs.statfsSync(this.root),reserved=[...(this.reserved?.values()||[])].reduce((a,b)=>a+b,0);
      if(disk.bavail*disk.bsize-reserved-pcm.length-65536<this.minFreeBytes)throw new CaptureError('Insufficient capture disk headroom',507);
    }
    const name=`${sequence}.f32le`,p=path.join(this.dir(id),tid,name);
    const c={sequence,first_sample,sample_count:count,byte_count:pcm.length,sha256:digest,file:`${tid}/${name}`};
    if(graph_frame!=null)c.graph_frame=graph_frame;
    if(t.storage)return {s,t,index,c,p:index.assign(c,t.segment_seconds)};
    return {s,t,index,c,p,ledger:path.join(this.dir(id),tid,'chunks.jsonl')};
  }
  chunk(id,tid,email,socketId,input){
    const record=this.prepareChunk(id,tid,email,socketId,input);if(record.duplicate)return record.duplicate;
    const {t,c,p}=record;const fd=fs.openSync(p,c.offset?'a':'wx',0o600);try{fs.writeFileSync(fd,input.pcm);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    if(t.ledger&&!t.storage){
      const log=fs.openSync(path.join(this.dir(id),tid,'chunks.jsonl'),'a',0o600);
      try{fs.writeFileSync(log,JSON.stringify(c)+'\n');fs.fsyncSync(log);}finally{fs.closeSync(log);}
    }
    return this.commitChunk(record);
  }
  commitChunk({s,t,index,c}){
    if(c.graph_frame!=null)index.graphOrigin??=c.graph_frame-c.first_sample;
    if(t.storage){index.commit(c);t.bytes+=c.byte_count;s.bytes+=c.byte_count;return c;}
    t.chunks.push(c);index.bySeq.set(c.sequence,c);index.highEnd=Math.max(index.highEnd,c.first_sample+c.sample_count);
    while(index.bySeq.has(index.next))index.next++;
    t.bytes+=c.byte_count;s.bytes+=c.byte_count;if(!t.ledger)this.save(s);return c;
  }
  async appendSegment(record,bytes,timing){
    const {t,c,p}=record;
    const started=timing?performance.now():0;
    this.handles??=new Map();
    let open=this.handles.get(t.track_id);
    if(open?.file!==p){
      if(open){this.handles.delete(t.track_id);await open.fd.close();}
      this.faultPoint?.('rotation',c);
      const fd=await fs.promises.open(p,c.offset?'r+':'wx',0o600);
      open={file:p,fd,end:(await fd.stat()).size};
      this.handles.set(t.track_id,open);
    }
    if(open.end!==c.offset)throw Error('Unexpected segment append position');
    const writing=timing?performance.now():0;
    for(let written=0;written<bytes.length;){
      const {bytesWritten}=await open.fd.write(bytes,written,bytes.length-written,c.offset+written);
      if(!bytesWritten)throw Error('Short segment write');
      written+=bytesWritten;
    }
    open.end+=bytes.length;
    this.faultPoint?.('append',c);
    const syncing=timing?performance.now():0;
    await open.fd.sync();
    this.faultPoint?.('data_synced',c);
    if(timing)Object.assign(timing,{segment_open_ms:writing-started,pcm_write_ms:syncing-writing,pcm_fsync_ms:performance.now()-syncing});
  }
  releaseWriter(tid){
    const open=this.handles?.get(tid);
    if(!open)return;
    this.handles.delete(tid);
    return open.fd.close();
  }
  async persistChunk(id,tid,email,socketId,input,authorize){
    this.writes??=new Map();this.reserved??=new Map();
    const entry=this.writes.get(tid)||{id,inFlight:new Map(),tail:Promise.resolve()};
    const {sequence,first_sample,graph_frame,pcm}=input;
    const pending=entry.inFlight.get(sequence);
    if(pending){
      this.bind(id,tid,email,socketId);
      authorize();
      const prior=pending.input;
      if(prior.first_sample!==first_sample||(prior.graph_frame??null)!==(graph_frame??null)||
        !Buffer.isBuffer(pcm)||!Buffer.isBuffer(prior.pcm)||!prior.pcm.equals(pcm))
        throw new CaptureError('Conflicting chunk retry');
      this.observe?.({stage:'capture_retry',track:tid,seq:sequence,outcome:'shared',queue_depth:entry.inFlight.size});
      const committed=await pending.task;
      authorize();
      return {...committed,duplicate:true};
    }
    if(entry.inFlight.size>=16){
      this.observe?.({stage:'capture_retry',track:tid,seq:sequence,outcome:'queue_full',queue_depth:entry.inFlight.size});
      throw new CaptureError('Capture write queue full',429);
    }
    const received=performance.now();
    const task=entry.tail.then(async()=>{
      const dequeued=performance.now();
      authorize();
      const record=this.prepareChunk(id,tid,email,socketId,input);
      if(record.duplicate){
        const [,track]=this.track(id,tid);await readChunkAsync(this.dir(id),track,record.duplicate);
        this.observe?.({stage:'capture_retry',track:tid,seq:sequence,outcome:'already_committed',queue_depth:entry.inFlight.size});
        return record.duplicate;
      }
      record.t.received_end=Math.max(record.t.received_end||0,record.c.first_sample+record.c.sample_count);
      const bytes=input.pcm.length;this.reserved.set(id,(this.reserved.get(id)||0)+bytes);
      const prepared=performance.now();
      const durable=async(file,mode,body)=>{
        const fd=await fs.promises.open(file,mode,0o600);
        try{await fd.writeFile(body);await fd.sync();}finally{await fd.close();}
      };
      const timing=this.observe?{}:undefined;
      try{
        if(record.t.storage)await this.appendSegment(record,pcm,timing);
        else await durable(record.p,'wx',input.pcm);
        const synced=performance.now();
        if(record.t.ledger&&!record.t.storage)await durable(record.ledger,'a',JSON.stringify(record.c)+'\n');
        this.faultPoint?.('before_index',record.c);
        const committed=this.commitChunk(record);
        this.faultPoint?.('committed',record.c);
        this.lastAck={at:performance.now(),ms:performance.now()-received};
        this.observe?.({stage:'capture',track:tid,seq:committed.sequence,queue_depth:entry.inFlight.size,
          queue_ms:dequeued-received,validate_hash_ms:prepared-dequeued,data_sync_ms:synced-prepared,
          index_commit_ms:this.lastAck.at-synced,durable_ms:this.lastAck.ms,...timing});
        this.onDemoMetric?.({stage:'capture',meetingId:id,durable_ms:this.lastAck.ms});
        return committed;
      }catch(error){
        await this.releaseWriter(tid);record.t.failure='PCM_WRITE_FAILED';this.save(record.s);throw error;
      }finally{this.reserved.set(id,this.reserved.get(id)-bytes);}
    }).finally(()=>{
      entry.inFlight.delete(sequence);
      if(!entry.inFlight.size)this.writes.delete(tid);
    });
    entry.inFlight.set(sequence,{input,task});
    this.writes.set(tid,entry);
    entry.tail=task.catch(()=>{});
    return task;
  }
  async drain(id,tid){
    await Promise.all([...(this.writes?.entries()||[])].filter(([key,e])=>e.id===id&&(!tid||key===tid)).map(([,e])=>e.tail));
  }
  anchor(id,tid,email,socketId,a){const [s,t]=this.bind(id,tid,email,socketId);if(s.phase==='FINALIZED'||t.closed||t.failure||t.clock.anchors.length>=64||!integer(a.source_sample)||typeof a.client_performance_ms!=='number'||!Number.isFinite(a.client_performance_ms))throw new CaptureError('Invalid clock anchor');t.clock.anchors.push({...a,server_received_ms:Date.now(),authority:'CLIENT_MONOTONIC_OBSERVATION_NOT_CLOCK_VALIDATION'});this.save(s);}
  close(id,tid,email,socketId,{final_sample,final_sequence,failure=null}){const [s,t]=this.bind(id,tid,email,socketId);if(t.closed){if(t.final_sample!==final_sample||t.final_sequence!==final_sequence)throw new CaptureError('Conflicting final flush');return t;}
    if(s.phase==='FINALIZED')throw new CaptureError('Finalized recording');if(!integer(final_sample)||!integer(final_sequence))throw new CaptureError('Invalid EOF');t.closed=true;t.final_sample=final_sample;t.final_sequence=final_sequence;if(failure||t.capture_error)t.failure=String(failure||t.capture_error).slice(0,200);this.save(s);return t;}
  disconnect(socketId){for(const s of this.cache.values()){if(s.phase==='FINALIZED')continue;for(const t of s.tracks)if(t.socket_id===socketId&&!t.closed)t.failure='DISCONNECTED_BEFORE_FLUSH';this.save(s);}}
  end(id,email){const s=this.owner(id,email);if(s.phase==='OPEN'){s.phase='FINALIZING';s.flush_deadline=Date.now()+10000;this.save(s);}return s;}
  finalize(id,verified=null){
    const s=this.required(id);if(s.phase==='FINALIZED')return s;if(s.phase!=='FINALIZING')throw new CaptureError('End Meeting required');
    for(const t of s.tracks){
      let cursor=0,seq=0;const issues=[];if(!t.closed)issues.push('MISSING_FINAL_FLUSH');if(t.failure)issues.push(t.failure);
      if(t.storage){
        Object.assign(t,verified?.[t.track_id]??sealTrack(this.dir(id),t));
        if(t.recovery)s.recovery_hold=true;
        continue;
      }
      const chunks=t.chunks.slice().sort((a,b)=>a.sequence-b.sequence);const files=fs.readdirSync(path.join(this.dir(id),t.track_id));const committedFiles=new Set(chunks.map(c=>c.file));if(files.some(f=>f.endsWith('.f32le')&&!committedFiles.has(`${t.track_id}/${f}`)))issues.push('ORPHAN_CHUNK_AFTER_INTERRUPTION');
      for(const c of chunks){const raw=fs.existsSync(path.join(this.dir(id),c.file))?fs.readFileSync(path.join(this.dir(id),c.file)):Buffer.alloc(0);if(hash(raw)!==c.sha256||raw.length!==c.byte_count)issues.push(`HASH_OR_SIZE_MISMATCH:${c.sequence}`);if(c.sequence!==seq||c.first_sample!==cursor)issues.push(`GAP_OR_ORDER:${seq}:${cursor}->${c.sequence}:${c.first_sample}`);seq=c.sequence+1;cursor=c.first_sample+c.sample_count;}
      if(cursor!==t.final_sample||seq!==t.final_sequence)issues.push('EOF_COVERAGE_MISMATCH');if(!cursor)issues.push('EMPTY_RECORDING');
      if(issues.length && t.turn_id){s.recovery_hold=true;t.recovery=recoverRuns(this.dir(id),t);}
      t.integrity={status:issues.length?'INCOMPLETE':'COMPLETE',issues,source_sample_count:cursor,accepted_sample_count:chunks.reduce((n,c)=>n+c.sample_count,0)};
      if(!issues.length){
        const p=path.join(this.dir(id),t.track_id,'original.wav'),h=Buffer.alloc(44),size=t.bytes;h.write('RIFF');h.writeUInt32LE(size+36,4);h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(3,20);h.writeUInt16LE(t.channels,22);h.writeUInt32LE(t.sample_rate,24);h.writeUInt32LE(t.sample_rate*t.channels*4,28);h.writeUInt16LE(t.channels*4,32);h.writeUInt16LE(32,34);h.write('data',36);h.writeUInt32LE(size,40);
        const temp=p+'.tmp';const fd=fs.openSync(temp,'w',0o600),digest=createHash('sha256');try{fs.writeSync(fd,h);digest.update(h);for(const c of chunks){const bytes=fs.readFileSync(path.join(this.dir(id),c.file));fs.writeSync(fd,bytes);digest.update(bytes);}fs.fsyncSync(fd);}finally{fs.closeSync(fd);}const sha256=digest.digest('hex');
        if(fs.existsSync(p)){if(hash(fs.readFileSync(p))!==sha256)throw new CaptureError('Existing original artifact conflict');fs.unlinkSync(temp);}else fs.renameSync(temp,p);
        t.audio={file:`${t.track_id}/original.wav`,sha256,sample_rate:t.sample_rate,channels:t.channels,sample_count:cursor,format:'WAV_IEEE_FLOAT32_ORIGINAL_CAPTURE'};
      }
    }
    const terminal={phase:'FINALIZED',finalized_at:new Date().toISOString(),job:{id:randomUUID(),status:'QUEUED'}};
    // Frozen capture manifest never changes when ASR state changes.
    const frozenPath=path.join(this.dir(id),'input_manifest.json');
    if(fs.existsSync(frozenPath))throw new CaptureError('Frozen manifest already exists; operator recovery required');
    this.faultPoint?.('before_manifest');
    json(frozenPath,{...s,...terminal,tracks:s.tracks.map(({socket_id,...t})=>t)});this.faultPoint?.('published');Object.assign(s,terminal);this.save(s);return s;
  }
  status(id,email){const s=this.authorize(id,email);return {meeting_id:id,phase:s.phase,owner:s.owner,roster:s.roster,expected_participants:s.roster.length,created_at:s.created_at,recording_started_at:s.recording_started_at??null,server_time:Date.now(),job:s.job,sync_revision:s.sync_revision||0,sync_merge_revision:s.sync_merge_revision||0,expires_at:s.expires_at,tracks:s.tracks.map(t=>({track_id:t.track_id,participant_id:t.participant_id,recording_epoch:t.recording_epoch,turn_id:t.turn_id??null,status:t.integrity?.status||t.failure||(t.capture_error?'CAPTURE_FAILED':null)||(t.closed?'FLUSHED':(t.bytes?'PCM_SAVED':'AUTHORIZED')),sample_rate:t.sample_rate,channels:t.channels,sample_count:t.integrity?.source_sample_count||(t.bytes/(4*t.channels)),persisted_samples:t.bytes/(4*t.channels),bytes:t.bytes,saved_chunks:t.chunks.length,segment_count:t.segments?.length??t.chunks?.segmentCount??(t.storage?0:t.chunks.length),saved_source_end:this.chunkIndex(t).highEnd,closed:Boolean(t.closed),failure:t.failure||t.capture_error||null,final_sample:t.final_sample??null,archive_health:t.archive_health??null,sync_status:s.sync_clocks?.[t.track_id]?.status||t.online_clock?.status||t.clock.status,clock_uncertainty_ms:s.sync_clocks?.[t.track_id]?.uncertainty_ns!=null?s.sync_clocks[t.track_id].uncertainty_ns/1e6:t.online_clock?.uncertainty_ms??null})),export_available:s.phase==='FINALIZED',result:s.job.status==='COMPLETE'?JSON.parse(fs.readFileSync(path.join(this.dir(id),'batch_result.json'))):null};}
  syncMerge(id){const s=this.required(id);if(!s.sync_merge_revision)return null;const p=path.join(this.dir(id),'synchronization',`merged-revision-${s.sync_merge_revision}.json`);return fs.existsSync(p)?JSON.parse(fs.readFileSync(p)):null;}
  report(id){
    const s=this.required(id),p=path.join(this.dir(id),'batch_result.json');
    const batch=fs.existsSync(p)?JSON.parse(fs.readFileSync(p)):null;
    const expected=s.turns?[...new Set(s.turns.filter(t=>t.approvedAt).map(t=>t.participant_id))]:s.roster;
    const missing=expected.filter(p=>!s.tracks.some(t=>t.participant_id===p&&t.integrity?.status==='COMPLETE'));
    return {meeting_id:id,expected_participants:expected.length,configured_participants:s.roster.length,valid_recording_count:s.tracks.filter(t=>t.audio).length,valid_participant_count:new Set(s.tracks.filter(t=>t.audio).map(t=>t.participant_id)).size,missing_participants:missing,unconfigured_expected_participants:0,
      tracks:s.tracks.map(t=>({track_id:t.track_id,participant_id:t.participant_id,recording_epoch:t.recording_epoch,source_settings:t.source_settings,audio:t.audio||null,sample_rate:t.sample_rate,channels:t.channels,turn_id:t.turn_id,streaming:this.streaming?.journals.get(id)?.mark(t.track_id)||null,recovery:t.recovery||null,sample_count:t.integrity?.source_sample_count,integrity:t.integrity,synchronization:s.sync_clocks?.[t.track_id]||t.clock,processing:batch?.tracks.find(r=>r.track_id===t.track_id)||{status:s.job.status}})),
      processing:s.job,merge_status:this.syncMerge(id)?.status||batch?.merge_status||'NOT_AVAILABLE',speaker_attribution:'UNVERIFIED_MIC_OWNER_ONLY',full_workflow_ready:false};
  }
  exportPacer(){
    let accumulated=0,at=performance.now();
    return async bytes=>{
      accumulated+=bytes;
      if(accumulated<65536)return;
      const now=performance.now(),active=[...this.cache.values()].some(s=>s.phase==='OPEN'&&s.tracks.some(t=>!t.closed&&!t.failure));
      if(active){
        const pressure=this.lastAck&&now-this.lastAck.at<1000&&this.lastAck.ms>this.ackPressureMs;
        const wait=Math.max(pressure?25:0,accumulated/this.exportRate*1000-(now-at));
        if(wait>0)await delay(wait);
      }
      accumulated=0;at=performance.now();
    };
  }
  exportFolder(s,token){
    if(!uuid(token))throw Error('Invalid temporary export identity');
    return path.join(this.dir(s.meeting_id),'zip-temp-v1-'+token);
  }
  releaseExport(s,token){
    if(!s.temporary_exports?.includes(token))return;
    const dir=this.exportFolder(s,token);
    if(fs.existsSync(dir)){
      if(path.dirname(fs.realpathSync(dir))!==fs.realpathSync(this.dir(s.meeting_id)))throw Error('Temporary export escaped meeting root');
      const children=fs.readdirSync(dir,{withFileTypes:true});
      // Only remove registered, generator-owned derivatives. Preserve unexpected contents for inspection.
      for(const e of children){
        if(e.isFile()&&/^(download\.zip(?:\.tmp-[a-f0-9-]{36})?|(?:artifacts|processing)-[a-f0-9]{16}\.json(?:\.tmp)?)$/.test(e.name))continue;
        if(e.isDirectory()&&/^export-projection-[A-Za-z0-9]+$/.test(e.name)&&fs.readdirSync(path.join(dir,e.name),{withFileTypes:true}).every(f=>f.isFile()&&/^[\w.-]+\.(json|jsonl|txt)$/.test(f.name)))continue;
        throw Error('Unrecognized temporary export entry; retained');
      }
      fs.rmSync(dir,{recursive:true});
    }
    s.temporary_exports=s.temporary_exports.filter(t=>t!==token);this.save(s);
  }
  finishDownload(id,target){
    const entry=this.downloads?.get(target);
    if(!entry)return;
    try{const state=this.required(id);if(!state.audit_hold)this.releaseExport(state,entry.token);}finally{entry.release();this.downloads.delete(target);}
  }
  async bundle(id,email,temporary=false){const s=this.owner(id,email);if(s.phase!=='FINALIZED')throw new CaptureError('Finalization pending');
    const pending=this.exportLocks.get(id);
    if(pending){await pending.catch(()=>{});return this.bundle(id,email,temporary);}
    const worker=this.liveTranscriptWorker?.(id)??this.streaming;
    const journalFile=worker?.shadow?'live_s02_shadow.sqlite':'streaming.sqlite';
    const journal=worker?.journals.get(id) || (worker&&fs.existsSync(path.join(this.dir(id),journalFile))?worker.journal(id):null);
    const streamHead=journal?.db.prepare('SELECT coalesce(max(id),0) AS n FROM events').get().n||0;
    const token=temporary?randomUUID():null;
    const scratch=temporary?this.exportFolder(s,token):this.dir(id);
    if(temporary){(s.temporary_exports??=[]).push(token);this.save(s);fs.mkdirSync(scratch,{mode:0o700});}
    let releaseSpace;
    const task=(async()=>{const jobSnapshot=structuredClone(s.job),reportSnapshot=this.report(id);const dir=this.dir(id),key=hash(Buffer.from((this.groupingEnabled?'artifact-schema-3.3-groups-v1:':'artifact-schema-3.3:')+JSON.stringify([jobSnapshot,streamHead,journal?.db.prepare('SELECT count(*) AS n FROM snapshots').get().n,journal?.db.prepare('SELECT track,seq,status,processed,finalized FROM progress ORDER BY track').all()])+JSON.stringify([s.sync_revision||0,s.sync_merge_revision||0]))).slice(0,16),target=path.join(scratch,temporary?'download.zip':`export-${key}.zip`);if(fs.existsSync(target))return target;
      const report=path.join(scratch,`processing-${key}.json`);json(report,reportSnapshot);const entries=[{name:'input_manifest.json',file:path.join(dir,'input_manifest.json')},{name:'processing_report.json',file:report}];
      for(const t of s.tracks){
        for(const run of t.recovery?.runs||[])entries.push({name:run.file,file:path.join(dir,run.file)});
        if(t.storage){
          for(const seg of t.integrity.status==='COMPLETE'?t.segments:[]){
            const name='original_segments/'+t.track_id+'/'+seg.id;
            const open=async function*(){for(const c of t.chunks.db.prepare('SELECT * FROM chunks WHERE segment=? ORDER BY offset').iterate(seg.id))yield await readChunkAsync(dir,t,c);};
            entries.push({name,open,size:seg.bytes});
          }
          if(t.audio)entries.push({name:'audio/'+t.audio.file,open:()=>wavStream(dir,t),size:t.bytes+wavHeader(t,t.audio.sample_count).length});
        }else{
          for(const c of t.chunks)if(fs.existsSync(path.join(dir,c.file)))entries.push({name:'original_chunks/'+c.file,file:path.join(dir,c.file)});
          if(t.audio)entries.push({name:'audio/'+t.audio.file,file:path.join(dir,t.audio.file)});
        }
      }
      for(const t of s.tracks){
        if(!t.integrity?.issues.includes('ORPHAN_CHUNK_AFTER_INTERRUPTION'))continue;
        const filenames=new Set(t.chunks.map(c=>path.basename(c.file)));
        for(const name of fs.readdirSync(path.join(dir,t.track_id)))if(/^\d+\.f32le$/.test(name)&&!filenames.has(name))entries.push({name:`unconfirmed_chunks/${t.track_id}/${name}`,file:path.join(dir,t.track_id,name)});
      }
      const stable=!['QUEUED','RUNNING'].includes(jobSnapshot.status);
      for(const name of ['batch_result.json','native_transcripts.jsonl','merged_transcript.json','merged_transcript.txt']){
        const candidate=name.startsWith('merged_transcript.')&&s.sync_merge_revision?path.join(dir,'synchronization',`merged-revision-${s.sync_merge_revision}.${name.split('.').at(-1)}`):path.join(dir,name);
        if(stable&&fs.existsSync(candidate))entries.push({name,file:candidate});
      }
      const syncDir=path.join(dir,'synchronization');if(stable&&fs.existsSync(syncDir))for(const name of fs.readdirSync(syncDir).filter(n=>/^(revision-\d+\.json|merged-revision-\d+\.(json|txt))$/.test(n)))entries.push({name:`synchronization/${name}`,file:path.join(syncDir,name)});
      if(stable)for(const t of s.tracks)for(const ext of ['json','txt']){
        const name=`${t.track_id}/transcript.${ext}`,file=path.join(dir,name);
        if(fs.existsSync(file))entries.push({name,file});
      }
      const projectionDir=path.join(scratch,'export-projection-'+randomUUID().replaceAll('-',''));
      fs.mkdirSync(projectionDir,{mode:0o700});
      try {
      if(journal){
        entries.push({name:`${journal.namespace}/events.jsonl`,file:journal.export(projectionDir,id,s)});
        for(const {track} of journal.db.prepare('SELECT DISTINCT track FROM events').all())entries.push({name:`${journal.namespace}/${track}.jsonl`,file:journal.export(projectionDir,id,s,track)});
        const file=path.join(projectionDir,'snapshots.jsonl'),fd=fs.openSync(file,'wx');
        try{for(const snap of journal.db.prepare('SELECT response FROM snapshots ORDER BY rowid').iterate())fs.writeFileSync(fd,snap.response+'\n');}finally{fs.closeSync(fd);}
        entries.push({name:`${journal.namespace}/snapshots.jsonl`,file});
      }
      await projectEntries(entries,projectionDir);
      for(const t of s.tracks.filter(t=>t.storage)){
        const file=path.join(projectionDir,t.track_id+'.jsonl'),fd=fs.openSync(file,'wx');
        try{
          for(const {file:logical,...c} of t.chunks){
            const run=t.recovery?.runs.find(r=>r.source_start_sample<=c.first_sample&&r.source_end_sample>=c.first_sample+c.sample_count);
            const source_entry=t.integrity.status==='COMPLETE'?'original_segments/'+t.track_id+'/'+c.segment:run?.file??null;
            fs.writeFileSync(fd,JSON.stringify({...c,source_entry,recovered_start:run?.source_start_sample??null})+'\n');
          }
        }
        finally{fs.closeSync(fd);}
        entries.push({name:'source_index/'+t.track_id+'.jsonl',file});
      }
      if(stable&&this.groupingEnabled) {
        for(const entry of entries.filter(e=>/^[a-f0-9-]+\/transcript\.json$/.test(e.name))) {
          try {
            const doc=JSON.parse(fs.readFileSync(entry.file,'utf8'));
            const groups=displayGroups(doc), prefix=`${doc.track_id}/grouped_transcript`;
            const jsonFile=path.join(projectionDir,`${doc.track_id}-grouped.json`);
            const txtFile=path.join(projectionDir,`${doc.track_id}-grouped.txt`);
            fs.writeFileSync(jsonFile,JSON.stringify({track_id:doc.track_id,groups}),{flag:'wx'});
            fs.writeFileSync(txtFile,groups.map(g=>`[${g.display_group_id}] ${g.source_segment_ids.join(', ')} · samples ${g.bounding_start_sample}–${g.bounding_end_sample} @ ${g.source_sample_rate} Hz\n${g.display_text}`).join('\n\n'),{flag:'wx'});
            entries.push({name:prefix+'.json',file:jsonFile},{name:prefix+'.txt',file:txtFile});
          } catch { /* Keep the original archive available if derived groups cannot be generated. */ }
        }
      }
      const pace=this.exportPacer();
      const artifacts=[];for(const entry of entries){const digest=createHash('sha256');let bytes=0;for await(const b of (entry.open?entry.open():fs.createReadStream(entry.file))){digest.update(b);bytes+=b.length;await pace(b.length);}artifacts.push({file:entry.name,sha256:digest.digest('hex'),bytes});}
      const artifactManifest=path.join(scratch,`artifacts-${key}.json`);json(artifactManifest,{schema_version:'mia-artifacts-3.2',path_convention:'ZIP_ROOT_RELATIVE',meeting_id:id,capture_manifest:'input_manifest.json',frozen_internal_capture_manifest_sha256:hash(fs.readFileSync(path.join(dir,'input_manifest.json'))),processing_status:jobSnapshot,tracks:projectReferences(reportSnapshot.tracks),files:artifacts});entries.push({name:'artifact_manifest.json',file:artifactManifest});
      const zipTemp=target+`.tmp-${randomUUID()}`;
      try {
        const size=artifacts.reduce((n,e)=>n+e.bytes+512,65536);
        releaseSpace=this.reserveDerivative(id,target,size);
        if(temporary){this.downloads??=new Map();this.downloads.set(target,{token,release:releaseSpace});}
        await writeZip(zipTemp,entries,pace);fs.renameSync(zipTemp,target);}
      finally {if(fs.existsSync(zipTemp))fs.unlinkSync(zipTemp);}
      return target;
      } finally {
        for(const name of fs.readdirSync(projectionDir))fs.unlinkSync(path.join(projectionDir,name));
        fs.rmdirSync(projectionDir);
      }})().catch(e=>{releaseSpace?.();if(temporary){this.downloads?.delete(path.join(scratch,'download.zip'));this.releaseExport(s,token);}throw e;}).finally(()=>{if(!temporary)releaseSpace?.();this.exportLocks.delete(id);});this.exportLocks.set(id,task);return task;
  }
  delete(id,email){const s=this.owner(id,email);if(this.readers.has(id)||this.streaming?.running||s.phase!=='FINALIZED'||['RUNNING','QUEUED'].includes(s.job.status)||this.exportLocks.has(id))throw new CaptureError('Wait for capture/processing/export completion');if(s.tracks.some(t=>t.storage))throw new CaptureError('BLOCKED_RAW_RECLAMATION: independent restore and retention approval required');const dir=this.dir(id);if(path.dirname(fs.realpathSync(dir))!==fs.realpathSync(this.root))throw new CaptureError('Storage escaped root');for(const name of fs.readdirSync(dir)){const p=path.join(dir,name);if(fs.lstatSync(p).isSymbolicLink())throw new CaptureError('Unexpected storage symlink');}this.streaming?.releaseJournal(id);for(const t of s.tracks)if(t.storage)t.chunks.close();fs.rmSync(dir,{recursive:true});fs.mkdirSync(dir,{mode:0o700});const tombstone={meeting_id:id,owner:s.owner,roster:s.roster,deleted:true,bytes:0,phase:'DELETED',deleted_at:new Date().toISOString()};this.cache.set(id,tombstone);this.save(tombstone);}
  async closeWriters(){await Promise.all([...(this.handles?.keys()||[])].map(tid=>this.releaseWriter(tid)));}
  closeIndexes(){for(const s of this.cache.values())for(const t of s.tracks||[])if(t.storage)t.chunks.close();}
  expire(){for(const s of this.cache.values()){
    if(this.preserveLegacy||s.tracks?.some(t=>t.storage)||s.deleted||s.expires_at>=Date.now()||s.recovery_hold||s.turns)continue;
    if(['OPEN','FINALIZING'].includes(s.phase)){s.phase='FINALIZING';for(const t of s.tracks)if(!t.closed)t.failure='RETENTION_EXPIRED_BEFORE_FINAL_FLUSH';this.finalize(s.meeting_id);s.job={...s.job,status:'NOT_RUN_RETENTION_EXPIRED'};this.save(s);}
    if(s.phase==='FINALIZED'&&!['RUNNING','QUEUED'].includes(s.job.status)&&!this.exportLocks.has(s.meeting_id))this.delete(s.meeting_id,s.owner);
  }}
}
