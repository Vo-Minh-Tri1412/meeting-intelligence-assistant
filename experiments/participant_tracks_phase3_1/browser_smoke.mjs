// Real Chrome renderer/AudioWorklet/WebRTC-to-SFU; FAKE devices only. Never a human-microphone PASS.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';import {createServer} from 'node:http';import {randomUUID,randomBytes,createHash} from 'node:crypto';import {fileURLToPath} from 'node:url';
import express from '../../apps/backend/node_modules/express/index.js';import {Server} from '../../apps/backend/node_modules/socket.io/wrapper.mjs';
import {captureModeHandler} from '../../apps/backend/controllers/captureMode.js';
import {installMultiTrack} from '../../apps/backend/multitrack/service.js';import {CaptureStore} from '../../apps/backend/multitrack/store.js';import {createMeetingMediaServer} from '../../apps/backend/meetings/mediasoup.js';
const dir=path.dirname(fileURLToPath(import.meta.url)),root=path.resolve(dir,'../..'),evidence=path.join(dir,'private_evidence',`browser-${Date.now()}`);fs.mkdirSync(evidence,{recursive:true});
const count=Number(process.argv[2]||6);if(![2,4,6].includes(count))throw Error('Choose a 2, 4 or 6 browser fixture');
const profile=path.join(evidence,'chrome-profile'),meeting=randomUUID(),roster=Array.from({length:count},(_,i)=>`browser-fixture-${i}@example.test`),app=express(),http=createServer(app),io=new Server(http,{cors:{origin:'http://127.0.0.1:19032',credentials:true}});app.use(express.json());
const identity=r=>{const match=(r.headers.cookie||'').match(/technical-client=(\d)/);return match&&roster[Number(match[1])];};
app.use((req,res,next)=>{res.setHeader('Access-Control-Allow-Origin','http://127.0.0.1:19032');res.setHeader('Access-Control-Allow-Credentials','true');req.session={user:{emailId:identity(req)}};next();});
io.use((s,next)=>{const emailId=identity(s.request);if(!emailId)return next(Error('Technical session required'));s.request.session={user:{emailId}};next();});
const token=randomBytes(32).toString('hex');process.env.MULTITRACK_ML_SERVICES=JSON.stringify([{identity:'browser-fixture-ml',meetings:[meeting],sha256:createHash('sha256').update(token).digest('hex')}]);
const mediaServer=await createMeetingMediaServer({io,listenIp:process.env.MEDIASOUP_LISTEN_IP||'127.0.0.1',announcedAddress:process.env.MEDIASOUP_ANNOUNCED_ADDRESS||'',rtcMinPort:Number(process.env.MEDIASOUP_RTC_MIN_PORT||40000),rtcMaxPort:Number(process.env.MEDIASOUP_RTC_MAX_PORT||49999)});const store=new CaptureStore(path.join(evidence,'capture'),{segmentPrimary:process.env.MIA_BENCH_LAYOUT!=='historical'});const profileRows=[];store.observe=r=>profileRows.push({...r,at_ms:performance.now()});let jobs=0;const pilot=installMultiTrack(app,io,{enabled:true,root,store,serverMicCapacity:6,getMeeting:async()=>({captureMode:'MULTITRACK',micCapacity:6,participants:roster,owner:{emailId:roster[0]}}),mediaServer,jobs:{enqueue(id){jobs++;const s=store.required(id);s.job.status='FAILED';s.job.error='BROWSER_CAPTURE_ONLY_INJECTED_ASR_FAILURE';store.save(s);}}});io.on('connection',socket=>{mediaServer.registerSocket(socket);pilot.register(socket);});
app.get('/meeting/:id/capture-mode',captureModeHandler(async id=>id===meeting?{meetId:id,captureMode:'MULTITRACK'}:null));
await new Promise(ok=>http.listen(19031,'127.0.0.1',ok));
const configPath=path.join(evidence,'browser.vite.config.mjs');fs.writeFileSync(configPath,`import base from ${JSON.stringify(path.join(root,'apps/frontend/vite.config.js').replaceAll('\\','/'))};export default {...base,server:{...base.server,open:false,port:19032,host:'127.0.0.1',strictPort:true}};`);
const vite=spawn(process.execPath,[path.join(root,'apps/frontend/node_modules/vite/bin/vite.js'),'--config',configPath],{cwd:path.join(root,'apps/frontend'),windowsHide:true,stdio:'ignore',env:{...process.env,VITE_MULTITRACK_CAPTURE_ENABLED:'true',VITE_API_BASE_URL:'http://127.0.0.1:19031'}});
// Explicit config file prevents Vite's repository server.open=true from opening user's normal browser.
const fakeAudio=process.env.MIA_FAKE_AUDIO_WAV;if(fakeAudio&&!fs.existsSync(fakeAudio))throw Error('MIA_FAKE_AUDIO_WAV does not exist');
const chromeArgs=['--headless=new','--remote-debugging-port=0',`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--use-fake-device-for-media-stream',...(fakeAudio?[`--use-file-for-fake-audio-capture=${fakeAudio}`]:[]),'--autoplay-policy=no-user-gesture-required','--mute-audio'];
const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',chromeArgs,{windowsHide:true,stdio:'ignore'});
const delay=ms=>new Promise(ok=>setTimeout(ok,ms));
async function until(f,ms=20000){const end=Date.now()+ms;while(Date.now()<end){const x=await f();if(x)return x;await delay(100);}throw Error('Condition timeout');}
class CDP{constructor(ws){this.ws=ws;this.n=0;this.pending=new Map();ws.addEventListener('message',e=>{const r=JSON.parse(e.data);if(r.id){const p=this.pending.get(r.id);this.pending.delete(r.id);if(r.error)p?.reject(Error(r.error.message));else p?.resolve(r.result);}});}async call(method,params={},sessionId){const id=++this.n;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params,sessionId}));});}}
let cdp;const contexts=[],pages=[];
try{
 await until(async()=>{try{return (await fetch('http://127.0.0.1:19032')).ok;}catch{return false;}});
 await until(()=>fs.existsSync(path.join(profile,'DevToolsActivePort')));const [port,wsPath]=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split(/\r?\n/);const ws=new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);await new Promise(ok=>ws.addEventListener('open',ok));cdp=new CDP(ws);
 const evaluate=async(p,expression)=>{const r=await cdp.call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},p);if(r.exceptionDetails)throw Error(r.exceptionDetails.text+' '+JSON.stringify(r.exceptionDetails.exception));return r.result.value;};
 const click=async(p,text)=>{
   await until(()=>evaluate(p,`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(text)});return b&&!b.disabled;})()`));
   const box=await evaluate(p,`(()=>{const e=[...document.querySelectorAll('button')].find(e=>e.textContent===${JSON.stringify(text)});if(!e||e.disabled)throw Error('Button absent/disabled: '+${JSON.stringify(text)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
   await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...box},p);await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...box},p);
 };
 for(let i=0;i<count;i++){
  const {browserContextId}=await cdp.call('Target.createBrowserContext');contexts.push(browserContextId);await cdp.call('Browser.setPermission',{permission:{name:'microphone'},setting:'granted',browserContextId});
  const {targetId}=await cdp.call('Target.createTarget',{url:'about:blank',browserContextId}),{sessionId}=await cdp.call('Target.attachToTarget',{targetId,flatten:true});pages.push(sessionId);await cdp.call('Page.enable',{},sessionId);await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:'window.miaCaptureMetrics=[];window.miaCaptureProfile=row=>window.miaCaptureMetrics.push(row);'},sessionId);await cdp.call('Network.enable',{},sessionId);
  await cdp.call('Network.setCookie',{name:'technical-client',value:String(i),url:'http://127.0.0.1',sameSite:'Lax'},sessionId);
  await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:"localStorage.setItem('userLoggedIn','true');const NativePeer=window.RTCPeerConnection;window.RTCPeerConnection=class extends NativePeer{constructor(...args){super(...args);(window.__technicalMediaConnections??=[]).push(this);}};"},sessionId);await cdp.call('Page.navigate',{url:`http://127.0.0.1:19032/meet/${meeting}${i===1?'?multitrack=0':''}`},sessionId);
  await until(()=>evaluate(sessionId,"document.body?.innerText.includes('Multi-track meeting')"));
 }
 const initialDom=await evaluate(pages[0],'document.body.innerText');fs.writeFileSync(path.join(evidence,'initial-dom.txt'),initialDom);
 for(const p of pages){await until(()=>evaluate(p,"!document.querySelector('textarea')"));await click(p,'Join audio meeting');await until(()=>evaluate(p,"document.body.innerText.includes('I authorize recording') && [...document.querySelectorAll('button')].find(b=>b.textContent==='Join audio meeting').disabled"));}
 for(const p of pages){await click(p,'Raise hand');await click(pages[0],'Approve');const rect=await evaluate(p,"(()=>{const r=document.querySelector('input[type=checkbox]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...rect},p);await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...rect},p);await click(p,'Authorize and start recording');await until(()=>evaluate(p,"document.body.innerText.includes('Local microphone recording: PCM_SAVED')"));}
 await until(()=>store.required(meeting).tracks.every(t=>t.chunks.length>5));
 await cdp.call('Page.reload',{},pages[count-1]);await until(()=>evaluate(pages[count-1],"document.body?.innerText.includes('Local microphone recording: IDLE')"));await click(pages[count-1],'Join audio meeting');await until(()=>evaluate(pages[count-1],"[...document.querySelectorAll('button')].find(b=>b.textContent==='Join audio meeting').disabled"));
 await click(pages[count-1],'Raise hand');await click(pages[0],'Approve');await evaluate(pages[count-1],"document.querySelector('input[type=checkbox]').click()");await click(pages[count-1],'Authorize and start recording');await until(()=>store.required(meeting).tracks.length===count+1&&store.required(meeting).tracks.at(-1).chunks.length>5);
 const forbidden=await evaluate(pages[1],`fetch('http://127.0.0.1:19031/pilot/${meeting}/audio/${store.required(meeting).tracks[0].track_id}',{credentials:'include'}).then(r=>r.status)`);if(forbidden!==403)throw Error('Unauthorized raw source read not rejected');
 let streamingEvidence=null;
 if(process.env.MULTITRACK_PRIMARY_ENABLED==='true'){
   const observations=[];let head=0;
   await until(()=>{const state=store.required(meeting),t=state.tracks.at(-1);
     for(const event of store.streaming.journal(meeting).db.prepare('SELECT id,row FROM events WHERE id>? ORDER BY id').all(head)){
       const r=JSON.parse(event.row);head=event.id;observations.push({at:Date.now()-Date.parse(state.created_at),track:r.track_id,end:r.source_sample_end,status:r.status});}
     if(t.capture_error)throw Error('PCM capture failed: '+t.capture_error);return t.bytes/(4*t.channels*t.sample_rate)>=60;},100000);
   const lags=observations.flatMap(r=>{const c=store.required(meeting).tracks.find(t=>t.track_id===r.track)?.online_clock;
     return c&&r.end>=c.sample&&r.end<=c.end_sample?[r.at-(c.ms+(r.end-c.sample)*c.ms_per_sample)]:[];}).sort((a,b)=>a-b);
   const byStatus={};
   for(const status of ['PARTIAL','FINAL']){
     const values=observations.filter(r=>r.status===status).flatMap(r=>{
       const c=store.required(meeting).tracks.find(t=>t.track_id===r.track)?.online_clock;
       return c&&r.end>=c.sample&&r.end<=c.end_sample?[r.at-(c.ms+(r.end-c.sample)*c.ms_per_sample)]:[];
     }).sort((a,b)=>a-b);
     byStatus[status]={n:values.length,p50_ms:values[Math.floor(values.length*.5)]??null,p95_ms:values[Math.floor(values.length*.95)]??null};
   }
   const response=await fetch(`http://127.0.0.1:19031/pilot/${meeting}/ml/snapshot`,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({start_ms:0,end_ms:45000,request_id:'browser-window'})});
   if(!response.ok)throw Error('ML snapshot failed '+response.status);const ml=await response.json();
   const j=store.streaming.journal(meeting);
   streamingEvidence={byStatus,ml_status:ml.status,ml_coverage:ml.coverage.length,ml_unmapped_segments:ml.unmapped_segments.length,latency_estimated_ms:{n:lags.length,p50:lags[Math.floor(lags.length*.5)],p95:lags[Math.floor(lags.length*.95)],max:lags.at(-1)},during_capture:j.db.prepare('SELECT track,status,count(*) AS revisions FROM events GROUP BY track,status').all(),
     watermarks:store.required(meeting).tracks.map(t=>({track:t.track_id,persisted:t.bytes/(4*t.channels),persisted_cursor:store.chunkIndex(t).highEnd,progress:j.mark(t.track_id)||null,clock:t.online_clock}))};
   if(!streamingEvidence.during_capture.some(r=>r.status==='PARTIAL')||!streamingEvidence.during_capture.some(r=>r.status==='FINAL'))throw Error('Live S01 publication missing');
 }
 const beforeEnd=await Promise.all(pages.map(p=>evaluate(p,"({text:document.body.innerText,remoteElements:document.querySelectorAll('figure video').length,worklet:typeof AudioWorkletNode,secure:window.isSecureContext,mediaConnectionStates:(window.__technicalMediaConnections||[]).map(p=>p.connectionState)})")));
 await click(pages[0],'End Meeting');await until(()=>store.required(meeting).phase==='FINALIZED');
 const terminal=store.required(meeting),wav=terminal.tracks.filter(t=>t.audio);
 const captureGate=wav.length===count?'PASS':'FAIL_GAPS';
 await until(()=>evaluate(pages[0],"document.body.innerText.includes('Download Results (.zip)')"));
 const zipInfo=await evaluate(pages[0],`fetch('http://127.0.0.1:19031/pilot/${meeting}/export.zip',{credentials:'include'}).then(async r=>({status:r.status,bytes:(await r.arrayBuffer()).byteLength}))`);
 const screenshot=await cdp.call('Page.captureScreenshot',{format:'png'},pages[0]);fs.writeFileSync(path.join(evidence,'final.png'),Buffer.from(screenshot.data,'base64'));
 const captureTiming=await Promise.all(pages.map(p=>evaluate(p,'window.miaCaptureMetrics')));
 fs.writeFileSync(path.join(evidence,'SERVER_TIMING.json'),JSON.stringify(profileRows));
 fs.writeFileSync(path.join(evidence,'CAPTURE_TIMING.json'),JSON.stringify(captureTiming));
 const report={layout:store.segmentPrimary?'segmented':'historical',evidence:'CHROME_RENDERERS_WITH_FAKE_MEDIA',meeting_id:meeting,contexts:count,capture_gate:captureGate,gaps:terminal.tracks.map(t=>({track:t.track_id,gaps:t.recovery?.gaps||[]})),complete_tracks:wav.length,incomplete_reconnect_epochs:terminal.tracks.filter(t=>!t.audio).length,reconnect_new_epoch:terminal.tracks.at(-1).recording_epoch===1,other_mic_read_http:forbidden,jobs,zip:zipInfo,streamingEvidence,per_page:beforeEnd.map(x=>({remoteElements:x.remoteElements,worklet:x.worklet,secure:x.secure,mediaConnectionStates:x.mediaConnectionStates,recordingIndicator:x.text.includes('Local microphone recording: PCM_SAVED')})),real_microphone_pass:false,permission_prompts:'FAKE_DEVICE_CDP_GRANT',private_evidence:evidence};fs.writeFileSync(path.join(evidence,'BROWSER_REPORT.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));if(captureGate!=='PASS'||zipInfo.status!==200)process.exitCode=2;
}catch(e){for(const [i,p]of pages.entries()){try{const snapshot=await cdp.call('Runtime.evaluate',{expression:'document.body.innerText',returnByValue:true},p);fs.writeFileSync(path.join(evidence,`failure-page-${i}.txt`),snapshot.result.value);}catch{}}fs.writeFileSync(path.join(evidence,'BROWSER_FAILURE.json'),JSON.stringify({message:e.message,evidence},null,2));console.error(e);process.exitCode=1;}
finally{if(cdp){for(const id of contexts)await cdp.call('Target.disposeBrowserContext',{browserContextId:id}).catch(()=>{});await Promise.race([cdp.call('Browser.close').catch(()=>{}),delay(1000)]);cdp.ws.close();}else chrome.kill();vite.kill();pilot.close();mediaServer.close();io.close();await new Promise(ok=>http.close(ok));}
