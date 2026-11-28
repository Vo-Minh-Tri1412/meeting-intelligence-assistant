import {ownCaptureRoot} from './storeOwner.js';
import {sealInWorker} from './sealTrack.js';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {wavStream,wavHeader} from './sourceReader.js';
import {randomUUID} from 'node:crypto';
import {captureGaps,snapshot,serviceIdentity} from './snapshots.js';
import {installLiveDemo} from './liveDemo.js';
import {createMlSnapshotConsumer} from './mlConsumer.js';
import {StreamingWorker} from './streaming.js';
import {clockWindow} from './clockWindow.js';
import {clockFit,project} from './timeline.js';
import {privileged,requestTurn,approveTurn,requireGrant,endTurn,openMic,promoteWaiting} from './turns.js';
import path from 'node:path';
import fs from 'node:fs';
import {CaptureStore,CaptureError} from './store.js';
import {BatchJobs} from './jobs.js';
import {ingestEvidence} from './synchronization.js';
import {spawn} from 'node:child_process';
import {rtcConfig} from './rtcConfig.js';
import {displayGroups} from './displayGroups.js';
import {createMeetingInsights,FINAL_RECAP_POLICY_VERSION} from '../live/insights.js';
import {projectFinalInsightsTranscript,readInsightsTranscript} from './insightsTranscript.js';
import {dailyUserId} from './dailyMedia.js';
const TRANSCRIPT_ROUTES=/^\/(?:streaming|transcripts|export\.zip|audio\/[^/]+|clock-audio\/[^/]+|s02-shadow(?:\/snapshot)?|demo\/.+)$/;
const LIVE_S02_MAX_SECONDS = 10;
const LIVE_S02_MERGE_GAP_MS = 300;

export function installMultiTrack(app,io,{enabled=false,groupingEnabled=false,liveDemoEnabled=process.env.MULTITRACK_LIVE_DEMO_ENABLED==='true',serverMicCapacity=Number(process.env.MULTITRACK_MIC_CAPACITY||5),root,getMeeting,claimProjectParticipant,store:givenStore,jobs:givenJobs,liveAnalyzer=null,meetingInsights=null,warmMeetingContext,mlConsumerOptions={},onJobStatus=null,dailyMedia=null,transcriptAccess=true}={}){
  if(!enabled)return {enabled:false,register(socket){socket.emit('pilot:config',{enabled:false});}};
  if(!Number.isSafeInteger(serverMicCapacity)||serverMicCapacity<1)throw Error('Invalid server microphone capacity');
  const shadowEnabled=process.env.MULTITRACK_S02_SHADOW_ENABLED==='true';
  const shadowMax=Number(process.env.MULTITRACK_S02_SHADOW_MAX_SECONDS??10);
  if(shadowEnabled&&![8,10].includes(shadowMax))throw Error('S02 shadow maximum must be 8 or 10 seconds');
  const soloS02Primary=process.env.MULTITRACK_S02_SOLO_PRIMARY==='true';
  const isSoloS02Room=state=>soloS02Primary&&transcriptAccess&&shadowEnabled&&shadowMax===10&&
    state.primaryCapture&&state.mediaTransport==='daily'&&state.roster.length===1&&state.micCapacity===1;
  const soloS02Only=process.env.MULTITRACK_S02_SOLO_ONLY==='true';
  if(soloS02Only&&(!soloS02Primary||!transcriptAccess||!shadowEnabled||shadowMax!==10))
    throw Error('S02-only pilot requires solo primary, transcript access, Shadow and the 10 s cap');
  const usesS02Only=state=>state?.live_asr_mode==='S02_ONLY';
  const liveAsrRequested=state=>state.primaryStreaming||process.env.MULTITRACK_PRIMARY_ENABLED==='true';
  const analysisWorker=id=>usesS02Only(store.required(id))?shadow:streaming;
  rtcConfig('configuration-validation');
  const captureRoot=givenStore?.root??process.env.MULTITRACK_STORAGE_ROOT??path.join(root,'runtime/multitrack');
  const releaseRoot=ownCaptureRoot(captureRoot);
  let store;
  try{store=givenStore||new CaptureStore(captureRoot,{
    preserveLegacy:true,maxMeetingBytes:Number(process.env.MULTITRACK_MEETING_BYTES||10*1024**3),maxTotalBytes:Number(process.env.MULTITRACK_TOTAL_BYTES||30*1024**3)});}catch(error){releaseRoot();throw error;}
  const isOpen=id=>{
    const state=store.load(id);
    return state?.phase==='OPEN'&&!state.deleted;
  };
  const finalTranscriptAvailable = (state) => ['COMPLETE','ASR_BATCH_BLOCKED'].includes(state.job?.status);
  const insights=meetingInsights&&createMeetingInsights({
    ...meetingInsights,
    isOpen,
    canPersist:async(id)=>{
      const record=await getMeeting(id).catch(()=>null);
      return record?.captureMode==='MULTITRACK'&&!record.deletedAt;
    },
    isActive:id=>Boolean(io.sockets.adapter.rooms.get(`pilot:${id}`)?.size)&&isOpen(id),
    readTranscript:id=>{
      const state=store.required(id);
      return {
        ...readInsightsTranscript(state,state.tracks.length?analysisWorker(id).journal(id):null),
        agenda: state.agenda || [],
      };
    },
    readFinalTranscript:async(id,jobId)=>{
      const state=store.required(id);
      if(state.job?.id!==jobId||!finalTranscriptAvailable(state))return null;
      try{
        const raw=await fs.promises.readFile(path.join(store.dir(id),'merged_transcript.json'),'utf8');
        return projectFinalInsightsTranscript(state,JSON.parse(raw));
      }catch(error){if(error.code==='ENOENT')return null;throw error;}
    },
    emit:async(id,event,payload,projectId,audience)=>{
      const sockets=io.sockets.adapter.rooms.get(`pilot:${id}`);
      if(!sockets?.size)return;
      const record=await getMeeting(id);
      if(record?.captureMode!=='MULTITRACK'||!isOpen(id))return;
      for(const socketId of sockets){
        const client=io.sockets.sockets.get(socketId);
        const email=client?.request.session?.user?.emailId;
        if(!record.participants?.includes(email))continue;
        const allowed=(!audience||audience.includes(email))
          &&(!projectId||await meetingInsights.canReadProject(projectId,email).catch(()=>false));
        if(client?.connected&&client.data.pilotMeeting===id&&client.rooms.has(`pilot:${id}`)){
          if (!allowed && event !== "live:project-advice") continue;
        const visible=allowed?payload:{advice:null,adviceVersion:payload.advice.version};
          client.emit(event,{meetingId:id,...visible});
        }
      }
    },
  });
  function finalRecapStatus(id) {
    if (!insights) return null;
    let state;
    try { state = store.load(id); } catch { return null; }
    if (!state?.final_recap_requested || state.deleted) return null;
    const jobId = state.job?.id ?? null;
    const available = finalTranscriptAvailable(state);
    if (available && jobId) void insights.finalizeRecap(id, jobId);
    const pending = (available && jobId) || (!state.finalization_error
      && (state.phase === 'FINALIZING' || ['QUEUED','RUNNING'].includes(state.job?.status)));
    return {
      jobId, status: pending ? 'pending' : 'unavailable',
      ...(pending && { stage: available ? 'reviewing' : 'preparing' }),
      ...(available && { policyVersion: FINAL_RECAP_POLICY_VERSION }),
    };
  }
  function addHighlight(state, { id, segmentId = null, author, timeMs }) {
    const highlights = state.highlights ??= [];
    const existing = highlights.find((row) => row.id === id);
    if (existing) return existing;
    if (highlights.length >= 100) throw new CaptureError("This meeting has reached its highlight limit.");
    const highlight = { id, segmentId, author, timeMs, createdAt: new Date().toISOString() };
    highlights.push(highlight);
    store.save(state);
    return highlight;
  }
  const onTranscriptCommitted=(id,update)=>{
    const state = store.load(id);
    if (state?.phase !== 'OPEN' || !state.roster.includes(update.track.participant_id)) return;
    const { track, result } = update;
    let changed = false;
    for (const row of result.rows) {
      const spoken = row.text?.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d").trim();
      if (row.status !== "FINAL" || row.disposition === "RETRACTED"
        || !/^(?:tro l[yi] oi[ ,]+|ai oi[ ,]+)?(?:danh dau doan nay|ghim doan nay|bookmark this)[.!?]*$/.test(spoken || "")) continue;
      const segmentId = `${track.track_id}:${row.key}`;
      if (state.highlights?.some(({ id }) => id === segmentId) || (state.highlights?.length ?? 0) >= 100) continue;
      const clock = project(state, track, row.source_sample_start, row.source_sample_end);
      addHighlight(state, { id: segmentId, segmentId, author: track.participant_id,
        timeMs: Math.max(0, Math.round(clock.start_ms ?? Date.parse(track.created_at) - Date.parse(state.created_at))) });
      changed = true;
    }
    if (changed) publish(id);
    insights?.onCommitted(id,update);
  };
  const streaming=new StreamingWorker(store,root,2*serverMicCapacity,{onCommitted:onTranscriptCommitted});
  store.streaming=streaming;
  const shadow=new StreamingWorker(store,root,2*serverMicCapacity,{shadow:true,onCommitted:(id,update)=>{
    if(usesS02Only(store.load(id))){
      onTranscriptCommitted(id,update);
      if(update.result.rows.length)void mlConsumer.poll(id).catch(()=>{});
    }
  }});
  store.s02Streaming=shadow;
  store.liveTranscriptWorker=analysisWorker;
  const wake=()=>{streaming.wake();shadow.wake();};
  if(shadowEnabled||[...store.cache.values()].some(state=>state.tracks?.some(track=>
    track.s02_shadow_max_seconds&&!track.closed&&!track.failure)))shadow.prewarm();
  shadow.recoverCommitted();
  if(process.env.MULTITRACK_S01_PREWARM==='true')streaming.prewarm();
  streaming.recoverCommitted();
  store.groupingEnabled=groupingEnabled;
  function statusFor(id,email,socketId) {
    const state=store.authorize(id,email);
    const operator=privileged(state,email);
    const status=store.status(id,email);
    const turns=(state.turns || []).filter(t=>!t.endedAt && (operator || t.participant_id===email))
      .map(({socketId:bound,...turn})=>({...turn, mine:turn.participant_id===email}));
    const speaking=new Set((state.turns||[]).filter(t=>t.approvedAt&&!t.endedAt).map(t=>t.turn_id));
    const audible_sessions=state.tracks.filter(t=>speaking.has(t.turn_id)&&!t.closed&&!t.failure&&!t.capture_error).map(t=>t.socket_id);
    const voice_sessions=state.phase==='OPEN'
      ? (state.turns||[]).filter(t=>speaking.has(t.turn_id)).map(t=>t.socketId)
      : [];
    const recording_failures=[...(state.turns||[]).filter(t=>t.capture_start_failed).map(t=>t.participant_id),
      ...state.tracks.filter(t=>t.capture_error||t.failure).map(t=>t.participant_id)];
    const previous=(state.turns||[]).findLast(t=>t.participant_id===email&&t.endedAt);
    const tracks=operator?status.tracks.map(t=>{
      const rawTrack=state.tracks.find(x=>x.track_id===t.track_id);
      const gaps=rawTrack?captureGaps(store,rawTrack).map(g=>({status:g.status,start:g.start,end:g.end})):[];
      return {...t,gaps};
    }):status.tracks.filter(t=>t.participant_id===email);
    const micOn=[...new Set((state.turns||[]).filter(t=>t.approvedAt&&!t.endedAt).map(t=>t.participant_id))];
    const waiting=[...new Set((state.turns||[]).filter(t=>t.auto&&!t.approvedAt&&!t.endedAt).map(t=>t.participant_id))];
    const mediaPeers=state.mediaTransport==='daily'
      ? [...(io.sockets.adapter.rooms.get(`pilot:${id}`)||[])].flatMap(socketId=>{
        const client=io.sockets.sockets.get(socketId);
        const name=client?.request.session?.user?.emailId;
        return client?.connected&&state.roster.includes(name)?[{id:socketId,name,userId:dailyUserId(id,socketId)}]:[];
      })
      : undefined;
    return {...status,mic_on:micOn,waiting,moderators:state.moderators||[],demo_enabled:Boolean(liveDemoEnabled&&operator),...(operator?{storage_capacity:store.capacity(state),streaming_startup:analysisWorker(id).startup??null}:{}),audible_sessions,last_turn:previous?{turn_id:previous.turn_id,reason:previous.reason,ended_at:previous.endedAt}:null,job:operator?status.job:{status:status.job.status}, result:operator?status.result:null, operator, is_host:state.owner===email, active_microphones:(state.turns||[]).filter(t=>t.approvedAt&&!t.endedAt).length,turns, mic_capacity:state.micCapacity||1,
       s02_shadow_enabled:Boolean((shadowEnabled||usesS02Only(state))&&state.primaryCapture&&state.owner===email),
      s02_only:usesS02Only(state),
       s02_primary_enabled:Boolean(state.owner===email&&(usesS02Only(state)||
        (isSoloS02Room(state)&&state.tracks.every(t=>t.s02_shadow_merge_gap_ms===300)))),
      roster:status.roster,tracks,voice_sessions,recording_failures:[...new Set(recording_failures)],media_peers:mediaPeers,
      highlights:state.highlights||[]};
  }
  const publish=id=>{
    for(const client of io.sockets.sockets.values()) {
      if(client.data.pilotMeeting!==id)continue;
      const email=client.request.session.user.emailId;
      if(!store.required(id).roster.includes(email)){client.disconnect(true);continue;}
      client.emit('pilot:status',statusFor(id,email,client.id));
    }
  };
  // Everyone in the meeting may read the live transcript; post-meeting outputs stay operator-only.
  const viewer=(id,email)=>store.authorize(id,email);
  const operator=(id,email)=>{
    const state=store.authorize(id,email);
    if(!privileged(state,email)) throw new CaptureError('Transcript access denied',403);
    return state;
  };
  async function refreshRoles(id){
    const state=store.required(id);
    if(!state.primaryCapture)return;
    let record;try{record=await getMeeting(id);}catch{throw new CaptureError('Meeting authorization unavailable',503);}
    if(record?.captureMode!=='MULTITRACK'||record.owner?.emailId!==state.owner||!Array.isArray(record.participants))throw new CaptureError('Meeting access denied',403);
    state.roster=record.participants;state.moderators=(record.moderators||[]).filter(email=>state.roster.includes(email));
  }
  // Tell the host once the post-meeting batch reaches a final state.
  const reportedJob=new Map();
  const reportJob=id=>{
    if(!onJobStatus)return;
    try{
      const state=store.required(id),status=state.job?.status;
      if(!['COMPLETE','FAILED','ASR_BATCH_BLOCKED','BLOCKED_RESTART','BLOCKED_CAPACITY'].includes(status))return;
      if(reportedJob.get(id)===status)return;
      reportedJob.set(id,status);onJobStatus(id,status,state);
    }catch{/* notification is best effort */}
  };
  const onJobChange=id=>{publish(id);reportJob(id);finalRecapStatus(id);};
  const jobs=givenJobs||new BatchJobs(store,{root,onChange:onJobChange});const timers=new Map(),syncBusy=new Set();
  if (insights) for (const state of store.cache.values()) {
    if (state.final_recap_requested && finalTranscriptAvailable(state)) finalRecapStatus(state.meeting_id);
  }
  const sealing=new Set();
  const finish=async id=>{const s=store.required(id);if(s.phase==='FINALIZED')return;if(s.phase!=='FINALIZING')return;
    if(Date.now()<s.flush_deadline&&s.tracks.some(t=>!t.closed&&!t.failure))return;
    await store.drain(id);if(s.phase!=='FINALIZING'||sealing.has(id))return;
    sealing.add(id);
    try{
    clearTimeout(timers.get(id));timers.delete(id);for(const turn of s.turns||[])if(!turn.endedAt)endTurn(s,turn.turn_id,s.owner,null,'MEETING_ENDED');for(const t of s.tracks)if(!t.closed&&!t.failure)t.failure='MISSING_FINAL_FLUSH';const segmented=s.tracks.filter(t=>t.storage);
    await Promise.all(segmented.map(t=>store.releaseWriter(t.track_id)));
    const verified=segmented.length?await sealInWorker(store.dir(id),segmented):null;
    delete s.finalization_error;
    store.finalize(id,verified);wake();publish(id);
    // Downloads can build a capture-only ZIP while the worker is running.
    jobs.enqueue(id);
    }catch(error){s.finalization_error=error.message;store.save(s);publish(id);throw error;
    }finally{sealing.delete(id);}
  };
  const maintenance=setInterval(()=>{store.expire();},60000);maintenance.unref();
  store.expire();
  const safe=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){if(res.headersSent||res.destroyed){res.destroy();return;}res.status(e.status||500).json({error:e.message});}};
  const email=req=>{const value=req.session?.user?.emailId;if(!value)throw new CaptureError('Login required',401);return value;};
  const registry=JSON.parse(process.env.MULTITRACK_ML_SERVICES||'[]');
  let pendingSnapshots=0;
  const checkSnapshotCapacity=()=>{
    if(pendingSnapshots>=16)throw new CaptureError('Snapshot capacity reached',429);
    pendingSnapshots++;
    return ()=>{pendingSnapshots--;};
  };
  const liveDemo=installLiveDemo(app,{store,streaming,analysisWorker,jobs,enabled:liveDemoEnabled,operator,email,safe});
  liveDemo.registerMlRoutes(()=>registry,checkSnapshotCapacity);
  const mlConsumer=createMlSnapshotConsumer({
    store,
    streaming,
    analysisWorker,
    prepareManualAnalysis:id=>usesS02Only(store.required(id))?shadow.finalizeForAnalysis(id):undefined,
    liveDemo,
    liveAnalyzer,
    checkCapacity:checkSnapshotCapacity,
    ...mlConsumerOptions,
  });
  liveAnalyzer?.setMlConsumer?.(mlConsumer);
  // Users see AI results only: transcripts, audio and exports stay on the server for the LLM
  // unless transcriptAccess is on (ASR QA / debugging, MULTITRACK_TRANSCRIPT_ACCESS=true).
  app.use('/pilot/:id',(req,res,next)=>transcriptAccess||!TRANSCRIPT_ROUTES.test(req.path)
    ?next():res.status(404).json({error:'Not available'}));
  app.use('/pilot/:id',async(req,res,next)=>{
    if(req.method==='OPTIONS')return next();
    if(!req.session?.user?.emailId)return res.status(401).json({error:'Login required'});
    try{await refreshRoles(req.params.id);next();}catch(e){res.status(e.status||503).json({error:e.message});}
  });
  liveDemo.registerDemoRoutes();
  function shadowMeeting(req){
    const id=req.params.id,state=store.owner(id,email(req));
    if(!state.primaryCapture||(!shadowEnabled&&!usesS02Only(state)))throw new CaptureError('S02 diagnostics unavailable',404);
    if(shadow.storageFailure)throw new CaptureError(shadow.storageFailure,503);
    return {id,state,journal:shadow.journal(id)};
  }
  app.get('/pilot/:id/s02-shadow',safe((req,res)=>{
    const {id,state,journal}=shadowMeeting(req);
    const tracks=state.tracks.filter(t=>t.s02_shadow_max_seconds);
    const byTrack=new Map(tracks.map(track=>[track.track_id,track]));
    const segments=journal.db.prepare('SELECT id,row FROM events ORDER BY id DESC LIMIT 100').all().reverse().map(event=>{
      const row=JSON.parse(event.row),track=byTrack.get(row.track_id);
      const bounds=project(state,track,row.source_sample_start,row.source_sample_end);
      return {...row,...bounds,journal_committed_at_ms:journal.publications.get(event.id)??null,
        ml_snapshot_eligible:Boolean(row.text.trim())&&bounds.clock_status==='VALIDATED_RELATIVE'};
    });
    const progress=tracks.map(track=>{
      const mark=journal.mark(track.track_id);
      const metrics=shadow.metrics.get(track.track_id);
      return {...metrics,track_id:track.track_id,status:mark?.status??'PENDING',
        finalized:mark?.finalized??0,backlog_s:Math.max(0,store.chunkIndex(track).highEnd-(mark?.processed??0))/track.sample_rate};
    });
    res.set('Cache-Control','no-store').json({namespace:journal.namespace,meeting_id:id,
      startup:shadow.startup,queue_depth:shadow.readyDepth(),segments,progress});
  }));
  app.post('/pilot/:id/s02-shadow/snapshot',safe(async(req,res)=>{
    const {id,journal}=shadowMeeting(req);
    const release=checkSnapshotCapacity();
    try{
      const result=await snapshot(store,journal,id,req.body??{},{identity:'shadow-qa:'+email(req)});
      res.set('Cache-Control','no-store').json(result);
    }finally{release();}
  }));
  app.get('/pilot/:id/streaming',safe((req,res)=>{
    const id=req.params.id;viewer(id,email(req));
    const worker=analysisWorker(id);
    if(worker.storageFailure)throw new CaptureError(worker.storageFailure,503);
    const journal=worker.journal(id),state=store.required(id);
    const limit=Math.min(200,Math.max(1,Number(req.query.limit)||100));
    const sinceId=req.query.since_id!=null?Number(req.query.since_id):null;
    const beforeId=req.query.before_id!=null?Number(req.query.before_id):null;
    const segmentId=req.query.segment_id;
    if(sinceId!=null&&(!Number.isSafeInteger(sinceId)||sinceId<0))throw new CaptureError('Invalid since_id',400);
    if(beforeId!=null&&(!Number.isSafeInteger(beforeId)||beforeId<1))throw new CaptureError('Invalid before_id',400);
    if(segmentId!=null&&(typeof segmentId!=='string'||!segmentId||segmentId.length>256||sinceId!=null||beforeId!=null))throw new CaptureError('Invalid segment_id',400);
    let rows;
    if(segmentId!=null){
      rows=journal.db.prepare('SELECT id,row FROM latest_events WHERE segment=?').all(segmentId);
    }else if(sinceId!=null){
      rows=journal.db.prepare('SELECT id,row FROM events WHERE id>? ORDER BY id ASC LIMIT ?').all(sinceId,limit+1);
    }else if(beforeId!=null){
      rows=journal.db.prepare('SELECT id,row FROM latest_events WHERE id<? ORDER BY id DESC LIMIT ?').all(beforeId,limit+1);
    }else{
      rows=journal.db.prepare('SELECT id,row FROM latest_events ORDER BY id DESC LIMIT ?').all(limit+1);
    }
    const page=rows.slice(0,limit);
    const head=journal.db.prepare('SELECT coalesce(max(id),0) AS n FROM events').get().n;
    const total=journal.db.prepare('SELECT count(*) AS n FROM latest_events').get().n;
    res.set('Cache-Control','no-store').json({
      mode:sinceId!=null?'DELTA':'LATEST',
      head_event_id:sinceId!=null?(page.at(-1)?.id??sinceId):beforeId!=null||segmentId!=null?0:head,
      total_segments:total,
      has_more:rows.length>page.length,
      segments:page.map(x=>{const r=JSON.parse(x.row);return {...r,event_id:x.id,meeting_id:id,...project(state,state.tracks.find(t=>t.track_id===r.track_id),r.source_sample_start,r.source_sample_end)};}),
      progress:state.tracks.map(t=>journal.mark(t.track_id)).filter(Boolean),
    });
  }));
  app.get('/pilot/:id/clock-audio/:track',safe(async(req,res)=>{
    const id=req.params.id;operator(id,email(req));const [,track]=store.track(id,req.params.track);
    const w=await clockWindow(store,id,track,Number(req.query.first),Number(req.query.last));
    res.set({'Cache-Control':'no-store','X-Source-Start':String(w.start),'X-Source-End':String(w.end),'X-Audio-SHA256':w.sha256}).type('audio/wav').send(w.wav);
  }));
  app.post('/pilot/:id/synchronization',safe(async(req,res)=>{
    const operator=email(req);store.owner(req.params.id,operator);
    if(!req.body||JSON.stringify(req.body).length>32768)throw new CaptureError('Invalid/oversized synchronization evidence',400);
    if(syncBusy.has(req.params.id))throw new CaptureError('Synchronization update in progress');
    syncBusy.add(req.params.id);
    try {
    let record;try{
      const id=req.params.id;let windows=null;
      if(store.required(id).phase==='OPEN'){
        windows={};for(const role of ['source','reference']){
          const range=req.body[role+'_window'];if(!range)throw Error('Committed clock windows required');
          const [,track]=store.track(id,req.body[role==='source'?'track_id':'reference_track_id']);
          const {wav,...proof}=await clockWindow(store,id,track,range.first,range.last);windows[role]=proof;
        }
        if(store.required(id).phase!=='OPEN')throw Error('Meeting ended during clock verification');
      }
      record=ingestEvidence(store,id,operator,req.body,windows);
    }catch(e){throw new CaptureError(e.message,400);}const s=store.required(req.params.id);
    if(s.phase==='OPEN'){void mlConsumer.poll(req.params.id).catch(()=>{});publish(req.params.id);return res.json(record);}
    await new Promise((ok,no)=>{const venvDir=process.env.MULTITRACK_RUNTIME_VENV||path.join(root,'.venv');const venvPy=path.join(venvDir,process.platform==='win32'?'Scripts/python.exe':'bin/python');const py=process.env.MULTITRACK_PY_LAUNCHER||((process.env.MULTITRACK_RUNTIME_VENV||fs.existsSync(venvPy))?venvPy:(process.platform==='win32'?'py':'python3'));const child=spawn(py,['-X','utf8',path.join(root,'experiments/participant_tracks_phase3_1/remerge.py'),'--job-dir',store.dir(req.params.id)],{cwd:root,windowsHide:true,stdio:'ignore',env:{...process.env,VIRTUAL_ENV:venvDir}});child.once('error',no);child.once('close',code=>code===0?ok():no(Error('Synchronization saved; merge revision failed. Individual/native outputs preserved.')));});
    s.sync_merge_revision=record.revision;store.save(s);if(!s.tracks.some(t=>t.storage))await store.bundle(req.params.id,operator);publish(req.params.id);res.json(record);
    } finally {syncBusy.delete(req.params.id);}
  }));
  app.post('/pilot/:id/batch/retry',safe((req,res)=>{
    const id=req.params.id,state=store.owner(id,email(req));
    if(!state.primaryCapture||state.phase!=='FINALIZED'||!['BLOCKED_RESTART','BLOCKED_CAPACITY'].includes(state.job.status)||store.exportLocks.has(id))throw new CaptureError('Batch is not eligible for a checkpoint retry');
    state.job={...state.job,status:'QUEUED',error:null};store.save(state);jobs.enqueue(id);res.status(202).json({status:state.job.status});
  }));
  app.get('/pilot/:id/status',safe((req,res)=>{
    const who=email(req), status=statusFor(req.params.id,who);
    const export_available=transcriptAccess&&status.export_available;
    res.set('Cache-Control','no-store').json({...status,export_available,can_download:export_available&&status.operator});
  }));
  app.get('/pilot/:id/transcripts',safe((req,res)=>{
    const who=email(req),s=operator(req.params.id,who),dir=store.dir(req.params.id);
    const read=name=>fs.existsSync(path.join(dir,name))?JSON.parse(fs.readFileSync(path.join(dir,name))):null;
    const individual=s.tracks.map(t=>read(`${t.track_id}/transcript.json`)).filter(Boolean).map(doc=>{
      const view={...doc,playback_allowed:true};
      if(groupingEnabled) {
        try {view.display_groups=displayGroups(doc);}
        catch {view.grouping_status='RAW_FALLBACK';}
      }
      return view;
    });
    res.set('Cache-Control','no-store');
    res.json({individual,merged:store.syncMerge(req.params.id)||read('merged_transcript.json')});
  }));
  app.get('/pilot/:id/export.zip',safe(async(req,res)=>{const state=operator(req.params.id,email(req)),temporary=state.tracks.some(t=>t.storage);
    const lease=state.tracks.length?store.pin(req.params.id,state.tracks[0].track_id):null;
    let p;
    try{p=await store.bundle(req.params.id,state.owner,temporary);res.set('Cache-Control','no-store');
      await new Promise((ok,no)=>res.download(p,`mia-${req.params.id}.zip`,e=>e?no(e):ok()));
    }finally{try{if(p&&temporary)store.finishDownload(req.params.id,p);}finally{lease?.release();}}}));
  app.get('/pilot/:id/audio/:track',safe(async(req,res)=>{const who=email(req),s=operator(req.params.id,who),[,t]=store.track(req.params.id,req.params.track);if(!t.audio)throw new CaptureError('No continuous playable recording; inspect processing report');res.set('Cache-Control','no-store');const lease=store.pin(req.params.id,t.track_id);
    try{
      if(!t.audio.virtual){await new Promise((ok,no)=>res.sendFile(path.join(store.dir(req.params.id),t.audio.file),e=>e?no(e):ok()));return;}
      const bytes=t.bytes+wavHeader(t,t.audio.sample_count).length;
      res.type('audio/wav').set('Accept-Ranges','bytes');
      const ranges=req.range(bytes);
      if(ranges===-1||ranges===-2||ranges&&ranges.length!==1){res.set('Content-Range','bytes */'+bytes).sendStatus(416);return;}
      const start=ranges?.[0]?.start??0,end=(ranges?.[0]?.end??bytes-1)+1;
      if(ranges)res.status(206).set('Content-Range',`bytes ${start}-${end-1}/${bytes}`);
      res.set('Content-Length',String(end-start));
      if(req.method==='HEAD'){res.end();return;}
      await pipeline(Readable.from(wavStream(store.dir(req.params.id),t,start,end,lease.generation)),res);
    }finally{lease.release();}}));
  app.delete('/pilot/:id/recordings',safe((req,res)=>{store.delete(req.params.id,email(req));res.json({status:'DELETED'});}));
  const serverUsed=()=>[...store.cache.values()].reduce((sum,s)=>sum+(s.phase==='OPEN'||s.phase==='FINALIZING'?(s.turns||[]).filter(t=>t.approvedAt&&!t.endedAt).length:0),0);
  const meetingCapacity=state=>Math.min(state.micCapacity||1,serverMicCapacity);
  const promote=state=>promoteWaiting(state,meetingCapacity(state),()=>serverUsed()<serverMicCapacity);
  function register(socket){
    socket.emit('pilot:config',{enabled:true,rtc:rtcConfig(socket.request.session?.user?.emailId||'')});
    const account=()=>{const e=socket.request.session?.user?.emailId;if(!e||!socket.connected)throw new CaptureError('Authenticated session required',403);return e;};
    const member=id=>{const s=store.authorize(id,account());if(socket.data.pilotMeeting!==id||!socket.rooms.has(`pilot:${id}`))throw new CaptureError('Join pilot first',403);return s;};
    const handle=(event,fn)=>socket.on(event,async(req,reply)=>{try{if(!req||JSON.stringify({...req,pcm:undefined}).length>8192)throw new CaptureError('Control too large',400);const result=await fn(req);reply?.({type:'OK',...result});}catch(e){reply?.({type:'FAILED',message:e.message});}});
    handle('pilot:join',async r=>{const e=account();
      let record=await getMeeting(r.meeting_id);
      if(record?.captureMode!=='MULTITRACK'||record.deletedAt)throw Error('Meeting does not accept multi-track capture');
      if(record.mediaTransport==='daily'&&r.daily_media!==true)throw Error('Reload the meeting to use Daily media.');
      if(record.captureMode==='MULTITRACK'){
        if(!record.participants?.includes(e)&&record.projectId&&await claimProjectParticipant?.(record,e))record=await getMeeting(r.meeting_id);
        if(!record.participants?.includes(e)) throw Error('Join the meeting before connecting');
        const existing=store.load(r.meeting_id);
        const state=existing||store.configure(r.meeting_id,record.owner.emailId,record.participants);
        state.primaryCapture=true;state.roster=record.participants;state.expected_participants=state.roster.length;
        state.moderators=record.moderators || [];
        state.micCapacity=record.micCapacity;state.primaryStreaming=record.primaryStreaming===true;
        state.outputLanguage=record.outputLanguage||'vi';
        state.agenda=record.agenda||[];
        state.mediaTransport=record.mediaTransport==='daily'?'daily':'mesh';
        // Keep one transcript source per room so journal entries and cursors survive a rejoin.
        if(!existing&&(liveAsrRequested(state)||(soloS02Only&&isSoloS02Room(state))))state.live_asr_mode='S02_ONLY';
        store.save(state);
      }
      const authedState=store.authorize(r.meeting_id,e);
      if(socket.data.pilotMeeting&&socket.data.pilotMeeting!==r.meeting_id)throw new CaptureError('Leave previous pilot first');
      const room=`pilot:${r.meeting_id}`;
      const peers=[...(io.sockets.adapter.rooms.get(room)||[])]
        .filter(id=>id!==socket.id).map(id=>io.sockets.sockets.get(id)).filter(peer=>peer?.connected);
      if(peers.some(peer=>peer.request.session?.user?.emailId===e))throw new CaptureError('This participant already has a connected session');
      if(!socket.connected)throw new CaptureError('Authenticated session required',403);
      const alreadyJoined=socket.rooms.has(room);
      socket.data.pilotMeeting=r.meeting_id;socket.data.meetingName=e;
      await socket.join(room);await socket.join(`protected:meeting:${r.meeting_id}`);
      if(authedState.mediaTransport==='daily')publish(r.meeting_id);
      else if(!alreadyJoined)socket.to(room).emit('pilot:peer-joined',{id:socket.id,name:e});
      if(authedState.phase==='OPEN'){
        insights?.open(r.meeting_id);
        void warmMeetingContext?.(r.meeting_id).catch(() => {});
      }
      return {peers:peers.map(peer=>({id:peer.id,name:peer.request.session.user.emailId})),status:statusFor(r.meeting_id,e,socket.id),media_transport:authedState.mediaTransport};});
    handle('pilot:media-token',async r=>{
      const state=member(r.meeting_id);
      if(state.mediaTransport!=='daily'||state.phase!=='OPEN'||!dailyMedia)throw Error('Daily media is unavailable for this meeting.');
      const {url,token}=await dailyMedia.authorize(r.meeting_id,socket.id).catch(()=>{
        throw Error('Could not connect to Daily. Try joining again.');
      });
      member(r.meeting_id);
      if(state.phase!=='OPEN')throw Error('Meeting is closed');
      return {url,token};
    });
    let lastReactionAt = -Infinity;
    handle('pilot:reaction', r => {
      const state = member(r.meeting_id);
      if (state.phase !== 'OPEN' || !['thumbs', 'idea', 'applause', 'celebrate', 'heart'].includes(r.icon)) {
        throw new CaptureError('Invalid meeting reaction.', 400);
      }
      const at = Date.now();
      if (at - lastReactionAt < 2500) throw new CaptureError('Give it a moment before reacting again.', 429);
      lastReactionAt = at;
      io.to(`pilot:${r.meeting_id}`).emit('pilot:reaction', {
        meetingId: r.meeting_id, reaction: { id: randomUUID(), icon: r.icon, author: account(), at },
      });
      return {};
    });
    handle('pilot:highlight',r=>{
      const state=member(r.meeting_id);
      if(state.phase!=='OPEN')throw Error('The meeting is closed.');
      const author=account();
      const last=state.highlights?.findLast(item=>item.author===author);
      if(last&&Date.now()-Date.parse(last.createdAt)<1500)return {highlight:last};
      const highlight=addHighlight(state,{id:randomUUID(),author,
        timeMs:Math.max(0,Date.now()-Date.parse(state.created_at))});
      publish(r.meeting_id);
      return {highlight};
    });
    handle('pilot:signal',r=>{const state=member(r.meeting_id);if(state.mediaTransport==='daily')throw Error('This meeting uses Daily media.');const other=io.sockets.sockets.get(r.to);if(!other||other.data.pilotMeeting!==r.meeting_id)throw new CaptureError('Unauthorized signaling recipient',403);other.emit('pilot:signal',{from:socket.id,name:account(),signal:r.signal});return {};});
    function changeTurn(r,action){
      const state=member(r.meeting_id);
      const turn=action(state,account());
      promote(state);store.save(state);publish(r.meeting_id);
      return {turn_id:turn.turn_id};
    }
    handle('pilot:request-turn',r=>changeTurn(r,(state,who)=>requestTurn(state,who,socket.id)));
    // Call UI: mic on = speaking grant given automatically while a microphone slot is free.
    handle('pilot:open-mic',r=>{
      const state=member(r.meeting_id),turn=openMic(state,account(),socket.id,meetingCapacity(state),serverUsed()<serverMicCapacity);
      store.save(state);publish(r.meeting_id);
      return {turn_id:turn.turn_id,approved:Boolean(turn.approvedAt)};
    });
    handle('pilot:recover-capture', r => {
      const state = member(r.meeting_id), who = account();
      const [, track] = store.bind(r.meeting_id, r.track_id, who, socket.id);
      if (state.phase !== 'OPEN') throw Error('Meeting is closed');
      if (!track.turn_id) throw Error('Capture cannot be recovered');
      const existing = state.turns?.find(turn => turn.recovered_from_turn_id === track.turn_id);
      if (existing) {
        if (existing.endedAt) throw Error('Capture recovery is no longer active');
        return { turn_id: existing.turn_id, approved: Boolean(existing.approvedAt) };
      }
      const oldTurn = requireGrant(state, who, socket.id, track.turn_id);
      if (!oldTurn.auto || track.closed || track.failure) throw Error('Capture cannot be recovered');

      // Retire the old epoch without claiming an EOF. In-flight commits already admitted can finish.
      track.capture_error = track.failure = 'pilot:chunk: acknowledgement timeout';
      endTurn(state, oldTurn.turn_id, who, socket.id, 'CAPTURE_ACK_TIMEOUT');
      const replacement = openMic(state, who, socket.id, meetingCapacity(state), serverUsed() < serverMicCapacity);
      replacement.recovered_from_turn_id = oldTurn.turn_id;
      store.save(state);
      void store.drain(r.meeting_id, track.track_id)
        .then(() => store.releaseWriter(track.track_id)).catch(() => {});
      wake();
      publish(r.meeting_id);
      return { turn_id: replacement.turn_id, approved: Boolean(replacement.approvedAt) };
    });
    handle('pilot:approve-turn',r=>changeTurn(r,(state,who)=>{
      const used=[...store.cache.values()].reduce((sum,s)=>sum+(s.phase==='OPEN'||s.phase==='FINALIZING'?(s.turns||[]).filter(t=>t.approvedAt&&!t.endedAt).length:0),0);
      if(used>=serverMicCapacity&&!state.turns?.find(t=>t.turn_id===r.turn_id)?.approvedAt)throw Error('Server microphone capacity reached');
      return approveTurn(state,who,r.turn_id,Math.min(state.micCapacity||1,serverMicCapacity));
    }));
    handle('pilot:end-turn',r=>changeTurn(r,(state,who)=>{
      const request=state.turns?.find(t=>t.turn_id===r.turn_id);
      const reason=request?.participant_id===who?'FINISHED':request?.approvedAt?'REVOKED':'DECLINED';
      const turn=endTurn(state,r.turn_id,who,socket.id,reason);
      // An off/revoke can arrive while the replacement grant is still waiting for its first track.
      const replacement=state.turns.find(t=>t.recovered_from_turn_id===turn.turn_id&&!t.endedAt&&!t.track_id);
      if(replacement)endTurn(state,replacement.turn_id,who,socket.id,reason);
      for(const t of state.tracks) if(t.turn_id===turn.turn_id&&!t.closed)t.failure||='GRANT_ENDED_BEFORE_FLUSH';
      wake();io.sockets.sockets.get(turn.socketId)?.emit('pilot:turn-ended',{turn_id:turn.turn_id});
      return turn;
    }));
    handle('pilot:start',r=>{const state=member(r.meeting_id);const grant=requireGrant(state,account(),socket.id,r.turn_id);if(state.tracks.some(t=>t.turn_id===r.turn_id))throw Error('Speaking turn already used');
      const s02Only=usesS02Only(state);
      const t=store.start(r.meeting_id,account(),socket.id,r);grant.capture_started_at=t.created_at;grant.track_id=t.track_id;
      t.streaming_requested=!s02Only&&liveAsrRequested(state);
      if(shadowEnabled&&state.primaryCapture&&t.storage&&t.streaming_requested)t.s02_shadow_max_seconds=shadowMax;
      if(t.s02_shadow_max_seconds&&isSoloS02Room(state))t.s02_shadow_merge_gap_ms=300;
      if(s02Only){t.s02_shadow_max_seconds=LIVE_S02_MAX_SECONDS;t.s02_shadow_merge_gap_ms=LIVE_S02_MERGE_GAP_MS;}
      store.save(state);if(t.streaming_requested)streaming.add(r.meeting_id,t);
      if(t.s02_shadow_max_seconds){shadow.prewarm();shadow.requestShadowAdmission();}
      publish(r.meeting_id);return {track_id:t.track_id,recording_epoch:t.recording_epoch,participant_id:t.participant_id};});
    handle('pilot:chunk',async r=>{const received=store.observe?performance.now():0;const state=member(r.meeting_id);const [,track]=store.track(r.meeting_id,r.track_id);requireGrant(state,account(),socket.id,track.turn_id);if(state.phase==='FINALIZING'&&Date.now()>=state.flush_deadline)throw Error('Capture flush deadline passed');
      if(Number.isFinite(r.prev_ack_rtt_ms))store.onDemoMetric?.({stage:'client_rtt',meetingId:r.meeting_id,rtt_ms:r.prev_ack_rtt_ms});
      const chunk=await store.persistChunk(r.meeting_id,r.track_id,account(),socket.id,r,()=>requireGrant(state,account(),socket.id,track.turn_id));
      if(track.s02_shadow_max_seconds&&!chunk.duplicate)shadow.sourceCommitted(track.track_id,chunk.sequence);
      wake();
      store.observe?.({stage:'capture_ack',track:track.track_id,seq:chunk.sequence,duplicate:Boolean(chunk.duplicate),handler_ms:performance.now()-received});
      return {sequence:chunk.sequence,first_sample:chunk.first_sample,sample_count:chunk.sample_count,sha256:chunk.sha256};});
    handle('pilot:capture-failed',r=>{const state=member(r.meeting_id),[,t]=store.bind(r.meeting_id,r.track_id,account(),socket.id);
      if(!t.closed&&!t.failure){
        const gap=r.graph_gap;
        if(gap&&[gap.source_start,gap.expected_frame,gap.observed_frame].every(n=>Number.isSafeInteger(n)&&n>=0))
          t.graph_gap={source_start:gap.source_start,expected_frame:gap.expected_frame,observed_frame:gap.observed_frame,authority:'CLIENT_AUDIO_GRAPH'};
        t.capture_error=String(r.reason||'CAPTURE_FAILED').slice(0,180);store.save(state);wake();publish(r.meeting_id);}return {};});
    handle('pilot:capture-start-failed',r=>{
      const state=member(r.meeting_id);
      const turn=requireGrant(state,account(),socket.id,r.turn_id);
      turn.capture_start_failed=true;
      // The start may have committed on the server before its acknowledgement was lost.
      const track=state.tracks.find(t=>t.track_id===turn.track_id);
      if(track&&!track.closed&&!track.failure)track.capture_error||='CAPTURE_START_FAILED';
      store.save(state);wake();publish(r.meeting_id);
      return {};
    });

    let probe;
    handle('pilot:clock-probe',r=>{
      member(r.meeting_id);store.bind(r.meeting_id,r.track_id,account(),socket.id);
      probe={token:randomUUID(),track:r.track_id,sent:performance.timeOrigin+performance.now()};
      return {token:probe.token};
    });
    handle('pilot:clock-sample',r=>{
      const state=member(r.meeting_id),[,track]=store.bind(r.meeting_id,r.track_id,account(),socket.id);
      const received=performance.timeOrigin+performance.now();
      if(!probe||probe.track!==track.track_id||probe.token!==r.token||track.closed||track.failure)throw Error('Invalid clock probe');
      const sent=probe.sent;probe=null;
      const points=track.clock_samples||[], prev=points.at(-1);
      if(received-sent>1000||!Number.isSafeInteger(r.sample)||r.sample<0||(prev&&r.sample<=prev.sample))throw Error('Unusable clock sample');
      const point={sample:r.sample,ms:(sent+received)/2-Date.parse(state.created_at),error:(received-sent)/2+128000/track.sample_rate};
      const fitPoints=[...points,point];if(fitPoints.length>64)fitPoints.splice(1,1);
      const fit=clockFit(fitPoints,track.sample_rate);
      if(fit&&Math.abs(fit.drift_ppm)>20000)throw Error('Inconsistent clock rate');
      track.online_clock=fit;track.clock_samples=fitPoints;store.save(state);return {};
    });
    handle('pilot:anchor',r=>{member(r.meeting_id);store.anchor(r.meeting_id,r.track_id,account(),socket.id,r.anchor);return {};});
    handle('pilot:flush',async r=>{const state=member(r.meeting_id);store.bind(r.meeting_id,r.track_id,account(),socket.id);await store.drain(r.meeting_id,r.track_id);await store.releaseWriter(r.track_id);const track=store.close(r.meeting_id,r.track_id,account(),socket.id,r);if(track.turn_id){endTurn(state,track.turn_id,account(),socket.id,'FLUSHED');promote(state);store.save(state);}wake();publish(r.meeting_id);await finish(r.meeting_id);return {};});
    handle('pilot:end',async r=>{member(r.meeting_id);const state=operator(r.meeting_id,account());const wasOpen=state.phase==='OPEN';state.end_requested_by??=account();
      if(wasOpen&&insights)state.final_recap_requested=true;
      const s=store.end(r.meeting_id,state.owner);publish(r.meeting_id);
      if(wasOpen&&s.mediaTransport==='daily')void dailyMedia?.close(r.meeting_id).catch(()=>console.warn('[daily] Media room cleanup failed'));
      if(s.phase==='FINALIZING'){io.to(`pilot:${r.meeting_id}`).emit('pilot:flush-request',{});if(!timers.has(r.meeting_id)){const timer=setTimeout(()=>{void finish(r.meeting_id).catch(e=>{s.finalization_error=e.message;store.save(s);publish(r.meeting_id);});},Math.max(0,s.flush_deadline-Date.now()));timer.unref();timers.set(r.meeting_id,timer);}await finish(r.meeting_id);}return {phase:s.phase};});
    socket.on('disconnect',()=>{const id=socket.data.pilotMeeting;const state=id?store.required(id):null;if(state){for(const t of state.turns||[]) if(t.socketId===socket.id&&!t.endedAt) endTurn(state,t.turn_id,t.participant_id,socket.id,'DISCONNECTED');promote(state);store.save(state);}store.disconnect(socket.id);for(const t of state?.tracks.filter(t=>t.socket_id===socket.id)||[])void store.drain(id,t.track_id).then(()=>store.releaseWriter(t.track_id)).catch(()=>{});wake();if(id){socket.to(`pilot:${id}`).emit('pilot:peer-left',{id:socket.id});publish(id);void finish(id).catch(e=>{const s=store.required(id);s.finalization_error=e.message;store.save(s);});}});
  }
  let closePromise;
  return {enabled:true,store,jobs,liveDemo,mlConsumer,insights,finalRecapStatus,register,close(){
    if(closePromise)return closePromise;
    insights?.close();
    clearInterval(maintenance);for(const t of timers.values())clearTimeout(t);
    closePromise=Promise.all([streaming,shadow].map(worker=>new Promise(resolve=>{
      worker.onClosed=resolve;
      worker.close();
    }))).then(async()=>{
      try{store.closeIndexes();await store.closeWriters();}finally{releaseRoot();}
    });
    return closePromise;
  }};
}
