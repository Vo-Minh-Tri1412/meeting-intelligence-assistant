// Loopback-only authenticated fixture sessions, two independent Chrome WAV devices, real workers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import express from '../../apps/backend/node_modules/express/index.js';
import {Server} from '../../apps/backend/node_modules/socket.io/wrapper.mjs';
import {createServer as viteServer} from '../../apps/frontend/node_modules/vite/dist/node/index.js';
import {captureModeHandler} from '../../apps/backend/controllers/captureMode.js';
import {createLiveAnalyzer} from '../../apps/backend/live/analyzer.js';
import {registerLiveHandlers} from '../../apps/backend/live/socketHandlers.js';
import {registerMeetingHandlers} from '../../apps/backend/websocket/meetingHandlers.js';
import {createAudioRelay} from '../../apps/backend/websocket/audioHandlers.js';
import {captureSettings} from '../../apps/backend/data/meets.js';
import {installMultiTrack} from '../../apps/backend/multitrack/service.js';
import {CaptureStore} from '../../apps/backend/multitrack/store.js';
import {launchChrome,until} from './qaChrome.mjs';

const dir=path.dirname(fileURLToPath(import.meta.url)),root=path.resolve(dir,'../..');
const inputs=process.argv.slice(2).map(f=>path.resolve(f));
assert.equal(inputs.length,2,'Pass two different speech WAV files');
const hashes=inputs.map(f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex'));
assert.notEqual(...hashes);
const evidence=path.join(dir,'private_evidence','room-'+Date.now());
fs.mkdirSync(evidence,{recursive:true});
const id=randomUUID(), members=['host@example.test','speaker@example.test'];
const record={meetId:id,name:'Original meeting QA',owner:{emailId:members[0]},participants:members,...captureSettings(2)};
const getMeeting=async key=>key===id?record:null;
const store=new CaptureStore(path.join(evidence,'capture'));
const app=express(),server=http.createServer(app);
const origin='http://127.0.0.1:19052';
const io=new Server(server,{cors:{origin,credentials:true}});
const identity=req=>members[Number((req.headers.cookie||'').match(/qa-user=([01])/)?.[1])];
app.use((req,res,next)=>{
  res.set({'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Credentials':'true'});
  req.session={user:{emailId:identity(req)}};next();
});
io.use((s,next)=>{s.request.session={user:{emailId:identity(s.request)}};next();});
app.get('/meeting/:id/capture-mode',captureModeHandler(getMeeting));
app.get('/meeting/workspace',(req,res)=>res.json({
  user:{emailId:identity(req),displayName:identity(req)===members[0]?'QA Host':'QA Speaker'},
  meetings:[record],projects:[],memberDirectory:{},
}));
app.get('/meeting/ice-config',(_,res)=>res.json({iceServers:[]}));
app.get('/user/preferences',(_,res)=>res.json({}));
const liveAnalyzer=createLiveAnalyzer({
  io, loadMeeting:getMeeting, geminiConfigured:false, autoByDefault:false,
  store:{loadCards:async()=>[],listRuns:async()=>[]},
  runJob:async()=>{throw Error('Unexpected external analysis in credential-free QA');},
});
const pilot=installMultiTrack(app,io,{root,store,enabled:true,liveDemoEnabled:true,getMeeting,liveAnalyzer,mlConsumerOptions:{fixture:true}});
const relay=createAudioRelay(io,{enabled:true,url:'ws://127.0.0.1:1/unused',secret:'fixture-only'.repeat(3),timeoutMs:1000});
const legacyEvents=[];
io.on('connection',socket=>{
  pilot.register(socket);
  const onLeave=relay.register(socket);
  socket.onAny(event=>{if(event==='audio:start'||event==='audio:frame')legacyEvents.push(event);});
  registerMeetingHandlers(io,socket,getMeeting,{onLeave});
  registerLiveHandlers(socket,liveAnalyzer,{loadMeeting:getMeeting,verifyApplied:async()=>null});
});
const browsers=[],pages=[];
let vite;
const norm=s=>s.replace(/\s+/g,' ').trim();
try{
  await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});
  const api='http://127.0.0.1:'+server.address().port;
  process.env.VITE_API_BASE_URL=api;
  const frontend=path.join(root,'apps/frontend');
  vite=await viteServer({root:frontend,server:{host:'127.0.0.1',port:19052,strictPort:true,open:false}});
  await vite.listen();
  for(const [i,wav] of inputs.entries()){
    const browser=await launchChrome(path.join(evidence,'chrome-'+i),wav);
    browsers.push(browser);
    const {cdp}=browser;
    await cdp.call('Browser.setPermission',{permission:{name:'microphone'},setting:'granted'});
    await cdp.call('Browser.setPermission',{permission:{name:'camera'},setting:'granted'});
    const {targetId}=await cdp.call('Target.createTarget',{url:'about:blank'});
    const {sessionId}=await cdp.call('Target.attachToTarget',{targetId,flatten:true});
    const call=(method,params={})=>cdp.call(method,params,sessionId);
    await call('Page.enable');await call('Network.enable');
    await call('Network.setCookie',{name:'qa-user',value:String(i),url:origin});
    await call('Page.addScriptToEvaluateOnNewDocument',{source:"localStorage.setItem('userLoggedIn','true')"});
    await call('Page.navigate',{url:origin+'/meet/'+id});
    const read=async expression=>{
      const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if(r.exceptionDetails)throw Error(r.exceptionDetails.text);
      return r.result.value;
    };
    const click=label=>until(()=>read(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.disabled);if(b)b.click();return !!b})()`));
    pages.push({click,read,call});
    await click('Mic: OFF');
    await until(()=>read("document.body.innerText.includes('Mic: ON')"));
    await click('Camera: OFF');
    await until(()=>read("document.body.innerText.includes('Camera: ON')"));
    await click('Join meeting room');
    await until(()=>read("!!document.querySelector('.meeting-controls')"));
    await read("(()=>{if(!document.querySelector('.mt-multitrack-panel'))document.querySelector('[aria-label=\"Show/hide transcript\"]').click()})()");
    await click('Raise hand');
    await pages[0].click('Approve');
    await read("document.querySelector('input[type=checkbox]').click()");
    await click('Authorize and start recording');
    await until(()=>read("document.querySelector('[data-recording-phase=PCM_SAVED]')!==null"));
  }
  const shared=io.sockets.adapter.rooms.get('meeting:'+id);
  assert.equal(shared?.size,2);
  for(const page of pages){
    await until(()=>page.read("Array.from(document.querySelectorAll('.video-tile:has(audio) video')).some(e=>e.srcObject?.getAudioTracks().some(t=>t.readyState==='live'&&!t.muted)&&e.srcObject?.getVideoTracks().some(t=>t.readyState==='live'&&!t.muted))&&document.querySelectorAll('.video-tile').length===2"));
  }
  assert.deepEqual(legacyEvents,[]);
  const host=pages[0], journal=store.streaming.journal(id);
  await host.click('LLM assistant');
  await until(()=>host.read("document.body.innerText.includes('GEMINI_NOT_CONFIGURED')"));
  await host.click('Transcript');
  function current(){return journal.db.prepare('SELECT row FROM latest_events').all().map(x=>JSON.parse(x.row)).filter(r=>r.disposition!=='RETRACTED'&&r.text.trim());}
  async function matchesDom(rows){
    const visible=await host.read("Array.from(document.querySelectorAll('[aria-label=\"Live S01 transcript\"] [data-segment-id]'),e=>[e.dataset.segmentId,e.textContent])");
    return rows.filter(r=>visible.some(([key,text])=>key===r.segment_id&&text.includes(r.track_id)&&text.includes(r.status+' r'+r.revision)&&text.includes(r.text)));
  }
  const observed=new Map();
  await until(async()=>{
    for(const r of await matchesDom(current()))observed.set(r.track_id,r);
    return observed.size===2;
  },120000);
  const hostTrack=store.required(id).tracks.find(t=>t.participant_id===members[0]);
  const committedBeforeMute=store.chunkIndex(hostTrack).length;
  assert.equal(await host.read("(()=>{const b=document.querySelector('[aria-label=\"Toggle microphone\"]');if(b?.title!=='Mute microphone')return false;b.click();return true;})()"),true);
  await until(async()=>store.chunkIndex(hostTrack).length>=committedBeforeMute+4&&host.read("document.querySelector('[aria-label=\"Toggle microphone\"]')?.title==='Turn on microphone'&&document.querySelector('[data-recording-phase=PCM_SAVED]')!==null"));
  assert.equal(await host.read("Array.from(document.querySelectorAll('details')).some(d=>d.querySelector(':scope > summary')?.textContent==='Advanced QA'&&!d.open)"),true);
  assert.equal(await pages[1].read("Array.from(document.querySelectorAll('summary')).some(s=>s.textContent==='Advanced QA')"),false);
  await host.click('End Meeting');
  await until(()=>{
    const job=store.required(id).job;
    if (/BLOCKED|FAILED|INCOMPLETE/.test(job.status)) throw Error('Batch '+job.status+'; inspect '+evidence);
    return job.status==='COMPLETE';
  },240000);
  const finals=await until(async()=>{
    const rows=await matchesDom(current().filter(r=>r.status==='FINAL'));
    return new Set(rows.map(r=>r.track_id)).size===2&&rows;
  },45000);
  const tracks=store.required(id).tracks;
  const docs=tracks.map(t=>JSON.parse(fs.readFileSync(path.join(store.dir(id),t.track_id,'transcript.json'))));
  await until(async()=>{
    const visible=await host.read("Array.from(document.querySelectorAll('.pilot-subtitle-group'),e=>[e.dataset.trackId,e.dataset.segmentId,e.innerText])");
    return docs.every(d=>d.segments.some(r=>r.text.trim()&&visible.some(([track,key,text])=>
      track===d.track_id&&key===String(r.source_segment_id)&&norm(text).includes(norm(r.text)))));
  },45000);
  for(const [i,d] of docs.entries()){
    assert.equal(d.audio_source.sha256,tracks[i].audio.sha256);assert.equal(d.track_id,tracks[i].track_id);
    assert.equal(d.participant_id,tracks[i].participant_id);assert.equal(d.status,'COMPLETE');
  }
  assert.notEqual(tracks[0].audio.sha256,tracks[1].audio.sha256);
  const playback=await host.read(`Promise.all(Array.from(document.querySelectorAll('[aria-label="Individual S02 transcripts"] audio[controls][src]'),async el=>{
    const res=await fetch(el.src,{credentials:'include',headers:{Range:'bytes=0-11'}});
    const bytes=new Uint8Array(await res.arrayBuffer());
    await Promise.race([el.play(),new Promise((_,reject)=>{
      setTimeout(()=>reject(Error('Playback startup timeout for '+el.src)),10000);
    })]);
    try {
      const start=el.currentTime;
      const deadline=performance.now()+5000;
      while(el.currentTime<=start && performance.now()<deadline) await new Promise(r=>setTimeout(r,50));
      return {track:el.src.split('/').at(-1),status:res.status,format:String.fromCharCode(...bytes.slice(8,12)),advanced:el.currentTime>start};
    } finally {
      el.pause();
    }
  }))`);
  assert.deepEqual(playback.map(p=>p.track).sort(),tracks.map(t=>t.track_id).sort());
  assert.ok(playback.every(p=>p.status===206 && p.format==='WAVE' && p.advanced));
  assert.deepEqual(legacyEvents,[]);
  assert.equal(await pages[1].read("!!document.querySelector('[aria-label=\"Live S01 transcript\"]')"),false);
  const screen=await host.call('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(path.join(evidence,'room.png'),Buffer.from(screen.data,'base64'));
  const report={kind:'NATIVE_WAV_TEST',original_ui:true,fixture_shared_room:true,capture_continued_during_call_mute:true,advanced_qa_access_verified:true,legacy_events:legacyEvents,meeting_id:id,python_executable:store.streaming.runtimeExecutable,input_sha256:hashes,live_rows:[...observed.values()],final_rows:finals,
    playback,external_inference:'GEMINI_NOT_CONFIGURED',batch:docs.map(d=>({track_id:d.track_id,status:d.status,segments:d.segments.length,sha256:d.audio_source.sha256})),
    merge:JSON.parse(fs.readFileSync(path.join(store.dir(id),'merged_transcript.json'))).status,physical_microphones:'NOT_EXECUTED'};
  fs.writeFileSync(path.join(evidence,'result.json'),JSON.stringify(report,null,2));
  console.log('Native WAV → journal → live DOM → S02 DOM verified:',evidence);
}catch(error){
  for(const [i,page] of pages.entries()){
    const visible=await page.read('document.body.innerText').catch(()=>null);
    if(visible)fs.writeFileSync(path.join(evidence,'failure-'+i+'.txt'),visible);
  }
  throw error;
}finally{
  for(const browser of browsers){browser.chrome.kill();browser.cdp.ws.close();}
  await vite?.close();liveAnalyzer.dispose(id);pilot.close();io.close();server.closeAllConnections();server.close();
}
