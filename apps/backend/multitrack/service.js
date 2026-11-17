import path from 'node:path';
import fs from 'node:fs';
import {CaptureStore,CaptureError} from './store.js';
import {BatchJobs} from './jobs.js';
import {ingestEvidence} from './synchronization.js';
import {spawn} from 'node:child_process';
import {rtcConfig} from './rtcConfig.js';
export function installMultiTrack(app,io,{enabled=false,root,getMeeting,store:givenStore,jobs:givenJobs}={}){
  if(!enabled)return {enabled:false,register(socket){socket.emit('pilot:config',{enabled:false});}};
  rtcConfig('configuration-validation');
  const store=givenStore||new CaptureStore(path.join(root,'runtime/multitrack'));
  const publish=id=>{const s=store.required(id);io.to(`pilot:${id}`).emit('pilot:status',store.status(id,s.owner));};
  const jobs=givenJobs||new BatchJobs(store,{root,onChange:publish});const timers=new Map(),syncBusy=new Set();
  const finish=async id=>{const s=store.required(id);if(s.phase==='FINALIZED')return;if(s.phase!=='FINALIZING')return;
    if(Date.now()<s.flush_deadline&&s.tracks.some(t=>!t.closed&&!t.failure))return;
    clearTimeout(timers.get(id));timers.delete(id);store.finalize(id);publish(id);
    // Capture-only ZIP is available before and even if native initialization fails.
    await store.bundle(id,s.owner);jobs.enqueue(id);
  };
  const maintenance=setInterval(()=>{store.expire();},60000);maintenance.unref();
  store.expire();
  const safe=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){res.status(e.status||500).json({error:e.message});}};
  const email=req=>{const value=req.session?.user?.emailId;if(!value)throw new CaptureError('Login required',401);return value;};
  app.post('/pilot/:id/synchronization',safe(async(req,res)=>{
    const operator=email(req);store.owner(req.params.id,operator);
    if(!req.body||JSON.stringify(req.body).length>32768)throw new CaptureError('Invalid/oversized synchronization evidence',400);
    if(syncBusy.has(req.params.id))throw new CaptureError('Synchronization update in progress');
    syncBusy.add(req.params.id);
    try {
    let record;try{record=ingestEvidence(store,req.params.id,operator,req.body);}catch(e){throw new CaptureError(e.message,400);}const s=store.required(req.params.id);
    await new Promise((ok,no)=>{const child=spawn(process.env.MULTITRACK_PY_LAUNCHER||'py',['-X','utf8',path.join(root,'experiments/participant_tracks_phase3_1/remerge.py'),'--job-dir',store.dir(req.params.id)],{cwd:root,windowsHide:true,stdio:'ignore',env:{...process.env,VIRTUAL_ENV:process.env.MULTITRACK_RUNTIME_VENV||path.join(root,'.venv')}});child.once('error',no);child.once('close',code=>code===0?ok():no(Error('Synchronization saved; merge revision failed. Individual/native outputs preserved.')));});
    s.sync_merge_revision=record.revision;store.save(s);await store.bundle(req.params.id,operator);publish(req.params.id);res.json(record);
    } finally {syncBusy.delete(req.params.id);}
  }));
  app.get('/pilot/:id/status',safe((req,res)=>res.json(store.status(req.params.id,email(req)))));
  app.get('/pilot/:id/transcripts',safe((req,res)=>{const who=email(req),s=store.authorize(req.params.id,who);const dir=store.dir(req.params.id);const read=name=>fs.existsSync(path.join(dir,name))?JSON.parse(fs.readFileSync(path.join(dir,name))):null;res.set('Cache-Control','no-store');res.json({individual:s.tracks.map(t=>read(`${t.track_id}/transcript.json`)).filter(Boolean).map(d=>({...d,playback_allowed:who===s.owner||who===d.participant_id})),merged:store.syncMerge(req.params.id)||read('merged_transcript.json')});}));
  app.get('/pilot/:id/export.zip',safe(async(req,res)=>{const p=await store.bundle(req.params.id,email(req));res.set('Cache-Control','no-store');res.download(p,`mia-${req.params.id}.zip`);}));
  app.get('/pilot/:id/audio/:track',safe((req,res)=>{const who=email(req),s=store.authorize(req.params.id,who),[,t]=store.track(req.params.id,req.params.track);if(who!==s.owner&&who!==t.participant_id)throw new CaptureError('Raw microphone owner/meeting owner required',403);if(!t.audio)throw new CaptureError('No continuous playable recording; inspect processing report');res.set('Cache-Control','no-store');res.sendFile(path.join(store.dir(req.params.id),t.audio.file));}));
  app.delete('/pilot/:id/recordings',safe((req,res)=>{store.delete(req.params.id,email(req));res.json({status:'DELETED'});}));
  function register(socket){
    socket.emit('pilot:config',{enabled:true,rtc:rtcConfig(socket.request.session?.user?.emailId||'')});
    const account=()=>{const e=socket.request.session?.user?.emailId;if(!e||!socket.connected)throw new CaptureError('Authenticated session required',403);return e;};
    const member=id=>{const s=store.authorize(id,account());if(socket.data.pilotMeeting!==id||!socket.rooms.has(`pilot:${id}`))throw new CaptureError('Join pilot first',403);return s;};
    const handle=(event,fn)=>socket.on(event,async(req,reply)=>{try{if(!req||JSON.stringify({...req,pcm:undefined}).length>8192)throw new CaptureError('Control too large',400);const result=await fn(req);reply?.({type:'OK',...result});}catch(e){reply?.({type:'FAILED',message:e.message});}});
    handle('pilot:configure',async r=>{const record=await getMeeting(r.meeting_id);const e=account();if(record.owner?.emailId!==e)throw new CaptureError('Stored meeting owner required',403);const s=store.configure(r.meeting_id,e,r.roster);return {status:store.status(s.meeting_id,e)};});
    handle('pilot:join',async r=>{const e=account();store.authorize(r.meeting_id,e);if(socket.data.pilotMeeting&&socket.data.pilotMeeting!==r.meeting_id)throw new CaptureError('Leave previous pilot first');const room=`pilot:${r.meeting_id}`;const ids=[...(io.sockets.adapter.rooms.get(room)||[])].filter(id=>id!==socket.id);if(ids.length>=6||ids.some(id=>io.sockets.sockets.get(id)?.request.session?.user?.emailId===e))throw new CaptureError('Six distinct account connections maximum');socket.data.pilotMeeting=r.meeting_id;await socket.join(room);socket.to(room).emit('pilot:peer-joined',{id:socket.id,name:e});return {peers:ids.map(id=>({id,name:io.sockets.sockets.get(id).request.session.user.emailId})),status:store.status(r.meeting_id,e)};});
    handle('pilot:signal',r=>{member(r.meeting_id);const other=io.sockets.sockets.get(r.to);if(!other||other.data.pilotMeeting!==r.meeting_id)throw new CaptureError('Unauthorized signaling recipient',403);other.emit('pilot:signal',{from:socket.id,name:account(),signal:r.signal});return {};});
    handle('pilot:start',r=>{member(r.meeting_id);const t=store.start(r.meeting_id,account(),socket.id,r);publish(r.meeting_id);return {track_id:t.track_id,recording_epoch:t.recording_epoch,participant_id:t.participant_id};});
    handle('pilot:chunk',r=>{member(r.meeting_id);const chunk=store.chunk(r.meeting_id,r.track_id,account(),socket.id,r);return {sequence:chunk.sequence,first_sample:chunk.first_sample,sample_count:chunk.sample_count,sha256:chunk.sha256};});
    handle('pilot:anchor',r=>{member(r.meeting_id);store.anchor(r.meeting_id,r.track_id,account(),socket.id,r.anchor);return {};});
    handle('pilot:flush',async r=>{member(r.meeting_id);store.close(r.meeting_id,r.track_id,account(),socket.id,r);publish(r.meeting_id);await finish(r.meeting_id);return {};});
    handle('pilot:end',async r=>{member(r.meeting_id);const s=store.end(r.meeting_id,account());publish(r.meeting_id);if(s.phase==='FINALIZING'){io.to(`pilot:${r.meeting_id}`).emit('pilot:flush-request',{});if(!timers.has(r.meeting_id)){const timer=setTimeout(()=>{void finish(r.meeting_id).catch(e=>{s.finalization_error=e.message;store.save(s);publish(r.meeting_id);});},Math.max(0,s.flush_deadline-Date.now()));timer.unref();timers.set(r.meeting_id,timer);}await finish(r.meeting_id);}return {phase:s.phase};});
    socket.on('disconnect',()=>{const id=socket.data.pilotMeeting;store.disconnect(socket.id);if(id){socket.to(`pilot:${id}`).emit('pilot:peer-left',{id:socket.id});publish(id);void finish(id).catch(e=>{const s=store.required(id);s.finalization_error=e.message;store.save(s);});}});
  }
  return {enabled:true,store,jobs,register,close(){clearInterval(maintenance);for(const t of timers.values())clearTimeout(t);}};
}
