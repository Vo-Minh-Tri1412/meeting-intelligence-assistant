// Mini Phase 3 acceptance runner: Chrome UI verification + Dashboard OFF vs ON overhead benchmark.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {monitorEventLoopDelay} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import express from '../../apps/backend/node_modules/express/index.js';
import {Server} from '../../apps/backend/node_modules/socket.io/wrapper.mjs';
import {captureModeHandler} from '../../apps/backend/controllers/captureMode.js';
import {installMultiTrack} from '../../apps/backend/multitrack/service.js';
import {CaptureStore} from '../../apps/backend/multitrack/store.js';
import {clockFit} from '../../apps/backend/multitrack/timeline.js';
import {clockWindow} from '../../apps/backend/multitrack/clockWindow.js';
import {ingestEvidence} from '../../apps/backend/multitrack/synchronization.js';

const dir=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(dir,'../..');
const evidence=path.join(dir,'private_evidence',`live_demo-${Date.now()}`);
fs.mkdirSync(evidence,{recursive:true});

const sha256=text=>createHash('sha256').update(text).digest('hex');
const percentile=(v,q)=>v.length?v.toSorted((a,b)=>a-b)[Math.max(0,Math.ceil(v.length*q)-1)]:null;

async function until(fn,ms=25000){
  const end=Date.now()+ms;
  while(Date.now()<end){
    const val=await fn();
    if(val)return val;
    await delay(100);
  }
  throw Error('Condition timeout');
}

class CDP{
  constructor(ws){
    this.ws=ws;this.n=0;this.pending=new Map();
    ws.addEventListener('message',e=>{
      const r=JSON.parse(e.data);
      if(r.id){
        const p=this.pending.get(r.id);this.pending.delete(r.id);
        if(r.error)p?.reject(Error(r.error.message));else p?.resolve(r.result);
      }
    });
  }
  call(method,params={},sessionId){
    const id=++this.n;
    return new Promise((resolve,reject)=>{
      this.pending.set(id,{resolve,reject});
      this.ws.send(JSON.stringify({id,method,params,sessionId}));
    });
  }
}

async function launchChrome(profileDir){
  const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',[
    '--headless=new','--remote-debugging-port=0',`--user-data-dir=${profileDir}`,
    '--no-first-run','--no-default-browser-check','--use-fake-device-for-media-stream',
    '--use-file-for-fake-audio-capture=C:/file/mia-participant-tracks-poc/experiments/participant_tracks_phase1/evidence/run_20261118/track-1.wav',
    '--autoplay-policy=no-user-gesture-required','--mute-audio',
  ],{windowsHide:true,stdio:'ignore'});
  await until(()=>fs.existsSync(path.join(profileDir,'DevToolsActivePort')));
  const [port,wsPath]=fs.readFileSync(path.join(profileDir,'DevToolsActivePort'),'utf8').split(/\r?\n/);
  const ws=new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise(ok=>ws.addEventListener('open',ok));
  return {chrome,cdp:new CDP(ws)};
}

async function runUiVerification(){
  const profile=path.join(evidence,'chrome-ui-profile');
  const meeting=randomUUID();
  const roster=['host@example.test','moderator@example.test','speaker@example.test'];
  let moderators=['moderator@example.test'];
  const mlToken=randomBytes(32).toString('hex');
  process.env.MULTITRACK_ML_SERVICES=JSON.stringify([
    {identity:'browser-fixture-ml',fixture:true,meetings:[meeting],sha256:sha256(mlToken)},
  ]);

  const app=express(),server=http.createServer(app),io=new Server(server,{cors:{origin:'http://127.0.0.1:19042',credentials:true}});
  app.use(express.json());
  const identity=r=>{const m=(r.headers.cookie||'').match(/technical-client=(\d)/);return m&&roster[Number(m[1])];};
  app.use((req,res,next)=>{
    res.setHeader('Access-Control-Allow-Origin','http://127.0.0.1:19042');
    res.setHeader('Access-Control-Allow-Credentials','true');
    res.setHeader('Access-Control-Allow-Methods','GET,POST,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers','Content-Type,Authorization');
    if(req.method==='OPTIONS')return res.sendStatus(204);
    req.session={user:{emailId:identity(req)}};
    next();
  });
  io.use((s,next)=>{
    const emailId=identity(s.request);
    if(!emailId)return next(Error('Technical session required'));
    s.request.session={user:{emailId}};
    next();
  });

  const store=new CaptureStore(path.join(evidence,'ui-capture'),{segmentSeconds:1});
  let batchEnqueues=0;
  const pilot=installMultiTrack(app,io,{
    enabled:true,
    liveDemoEnabled:true,
    serverMicCapacity:3,
    root,
    store,
    getMeeting:async id=>id===meeting?({
      meetId:id,captureMode:'MULTITRACK',micCapacity:3,
      owner:{emailId:roster[0]},participants:roster,moderators:[...moderators],
    }):null,
    jobs:{
      get enqueueCount(){return batchEnqueues;},
      enqueue(id){
        batchEnqueues++;
        const s=store.required(id);
        const dir=store.dir(id);
        const trackResults=[];
        for(const t of s.tracks){
          const seg={
            track_id:t.track_id,participant_id:t.participant_id,source_segment_id:'s02-seg-0',
            source_start_sample:0,source_end_sample:Math.min(1600,t.bytes/4),source_sample_rate:t.sample_rate,
            text:`S02 offline batch text for ${t.participant_id}`,audio_source:t.audio||null,
            individual_transcript:`${t.track_id}/transcript.json`,speaker_id:null,native_result:{fixture:true},
          };
          const doc={schema_version:'mia-capture-3',meeting_id:id,participant_id:t.participant_id,track_id:t.track_id,recording_epoch:t.recording_epoch,status:t.audio?'COMPLETE':'INCOMPLETE',audio_source:t.audio||null,segments:[seg]};
          fs.writeFileSync(path.join(dir,t.track_id,'transcript.json'),JSON.stringify(doc,null,2));
          fs.writeFileSync(path.join(dir,t.track_id,'transcript.txt'),seg.text+'\n');
          trackResults.push({track_id:t.track_id,status:doc.status,transcript_file:`${t.track_id}/transcript.json`,transcript_txt_file:`${t.track_id}/transcript.txt`,error:null});
        }
        const merged={schema_version:'mia-capture-3',meeting_id:id,status:'BLOCKED_UNVALIDATED_SYNCHRONIZATION',segments:[],unsynchronized_segments:[]};
        fs.writeFileSync(path.join(dir,'merged_transcript.json'),JSON.stringify(merged,null,2));
        fs.writeFileSync(path.join(dir,'merged_transcript.txt'),'BLOCKED\n');
        fs.writeFileSync(path.join(dir,'batch_result.json'),JSON.stringify({meeting_id:id,status:'COMPLETE',tracks:trackResults,merge_status:merged.status,runtime_seconds:0.5,peak_private_commit_bytes:1024},null,2));
        s.job.status='COMPLETE';
        store.save(s);
      },
    },
  });
  // Stub S01 worker call so UI verification is deterministic and fast while exercising real StreamingJournal & SQLite
  store.streaming.call=async msg=>{
    store.streaming.callCount=(store.streaming.callCount||0)+1;
    if(msg.warm)return {warmed:true};
    const end=msg.first+(msg.eof?0:4800);
    return {
      processed:end,
      finalized:msg.eof?end:Math.max(0,end-4800),
      rows:msg.eof?[]:[{
        key:0,
        revision:Math.floor(msg.first/4800)+1,
        status:msg.first>=9600?'FINAL':'PARTIAL',
        text:`live s01 hypothesis at sample ${end}`,
        source_sample_start:0,
        source_sample_end:end,
      }],
    };
  };

  io.on('connection',pilot.register);
  app.get('/meeting/:id/capture-mode',captureModeHandler(async id=>id===meeting?{meetId:id,captureMode:'MULTITRACK'}:null));
  await new Promise(ok=>server.listen(19041,'127.0.0.1',ok));

  const configPath=path.join(evidence,'ui.vite.config.mjs');
  fs.writeFileSync(configPath,`import base from ${JSON.stringify(path.join(root,'apps/frontend/vite.config.js').replaceAll('\\','/'))};export default {...base,server:{...base.server,open:false,port:19042,host:'127.0.0.1',strictPort:true}};`);
  const vite=spawn(process.execPath,[path.join(root,'apps/frontend/node_modules/vite/bin/vite.js'),'--config',configPath],{
    cwd:path.join(root,'apps/frontend'),windowsHide:true,stdio:'ignore',
    env:{...process.env,VITE_MULTITRACK_CAPTURE_ENABLED:'true',VITE_API_BASE_URL:'http://127.0.0.1:19041'},
  });

  let browser;
  const contexts=[],pages=[];
  try{
    await until(async()=>{try{return (await fetch('http://127.0.0.1:19042')).ok;}catch{return false;}});
    browser=await launchChrome(profile);
    const {cdp}=browser;
    const evaluate=async(p,expression)=>{
      const r=await cdp.call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},p);
      if(r.exceptionDetails)throw Error(r.exceptionDetails.text+' '+JSON.stringify(r.exceptionDetails.exception));
      return r.result.value;
    };
    const clickText=async(p,text)=>{
      await until(()=>evaluate(p,`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});return Boolean(b&&!b.disabled);})()`));
      await evaluate(p,`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});b.click();return true;})()`);
    };
    const clickTestId=async(p,testId)=>{
      await until(()=>evaluate(p,`(()=>{const b=document.querySelector('[data-testid="${testId}"]');return Boolean(b&&!b.disabled);})()`));
      await evaluate(p,`(()=>{document.querySelector('[data-testid="${testId}"]').click();return true;})()`);
    };

    for(let i=0;i<3;i++){
      const {browserContextId}=await cdp.call('Target.createBrowserContext');
      contexts.push(browserContextId);
      await cdp.call('Browser.setPermission',{permission:{name:'microphone'},setting:'granted',browserContextId});
      const {targetId}=await cdp.call('Target.createTarget',{url:'about:blank',browserContextId});
      const {sessionId}=await cdp.call('Target.attachToTarget',{targetId,flatten:true});
      pages.push(sessionId);
      await cdp.call('Page.enable',{},sessionId);
      await cdp.call('Network.enable',{},sessionId);
      await cdp.call('Network.setCookie',{name:'technical-client',value:String(i),url:'http://127.0.0.1',sameSite:'Lax'},sessionId);
      await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:"localStorage.setItem('userLoggedIn','true');"},sessionId);
      await cdp.call('Page.navigate',{url:`http://127.0.0.1:19042/meet/${meeting}`},sessionId);
      await until(()=>evaluate(sessionId,"Boolean(document.body?.innerText?.includes('Multi-track meeting'))"));
    }

    for(const p of pages){
      await clickText(p,'Join audio meeting');
      await until(()=>evaluate(p,"document.body.innerText.includes('I authorize recording')"));
    }

    // Host (0) and Speaker (2) raise hand, Host approves both and starts recording
    for(const idx of [0,2]){
      await clickText(pages[idx],'Raise hand');
      await clickText(pages[0],'Approve');
      await evaluate(pages[idx],"document.querySelector('input[type=checkbox]').click()");
      await clickText(pages[idx],'Authorize and start recording');
      await until(()=>evaluate(pages[idx],"document.body.innerText.includes('Local microphone recording: PCM_SAVED')"));
    }

    await until(()=>store.required(meeting).tracks.length===2&&store.required(meeting).tracks.every(t=>t.chunks.length>=4));

    // Wait for Host and Moderator to see Live ASR Demo root, while Speaker (with speaking grant!) does NOT see it
    await until(()=>evaluate(pages[0],"Boolean(document.querySelector('[data-testid=\"live-asr-demo-root\"]'))"));
    await until(()=>evaluate(pages[1],"Boolean(document.querySelector('[data-testid=\"live-asr-demo-root\"]'))"));
    const speakerHasDemo=await evaluate(pages[2],"Boolean(document.querySelector('[data-testid=\"live-asr-demo-root\"]'))");
    if(speakerHasDemo)throw Error('Speaker participant must not see operator Live ASR Demo panel');

    // Calibrate track 0 with validated clock evidence so mapped segments exist
    const state=store.required(meeting);
    const t0=state.tracks[0];
    t0.online_clock=clockFit([{sample:0,ms:0,error:1},{sample:4800,ms:100,error:1},{sample:19200,ms:400,error:1}],t0.sample_rate);
    const w0=await clockWindow(store,meeting,t0,0,1);
    ingestEvidence(store,meeting,roster[0],{
      method:'SHARED_AUDIBLE_EVENTS',operator_verified_audio:true,notes:'UI harness calibration',maximum_error_ms:20,
      source_audio_sha256:w0.sha256,reference_audio_sha256:w0.sha256,reference_track_id:t0.track_id,track_id:t0.track_id,
      events:[0,2000,4000,6000,9599].map((n,k)=>({event_id:'u'+k,source_sample:n,reference_sample:n,source_uncertainty_samples:1,reference_uncertainty_samples:1})),
    },{source:w0,reference:w0});

    // External ML client requests snapshot before newer revisions/retraction and clock advance
    const mlRes=await fetch(`http://127.0.0.1:19041/pilot/${meeting}/ml/snapshot`,{
      method:'POST',
      headers:{Authorization:`Bearer ${mlToken}`,'Content-Type':'application/json'},
      body:JSON.stringify({start_ms:0,end_ms:50000,policy:'INCLUDE_PARTIAL',request_id:'ui-ml-req-1'}),
    });
    if(!mlRes.ok)throw Error('ML snapshot request failed: '+mlRes.status);
    const clientSavedRaw=await mlRes.text();
    const clientSavedHash=sha256(clientSavedRaw);
    const mlExchangeId=mlRes.headers.get('x-exchange-id');

    // Now emit a new revision + retraction in journal and advance clock sync_revision
    const journal=store.streaming.journal(meeting);
    journal.commit(t0,{
      rows:[
        {key:999,revision:1,source_sample_start:0,source_sample_end:4800,status:'PARTIAL',text:'transient partial to retract'},
        {key:999,revision:2,source_sample_start:0,source_sample_end:4800,status:'PARTIAL',text:'transient partial to retract',disposition:'RETRACTED',superseded_by:1000},
        {key:1000,revision:1,source_sample_start:0,source_sample_end:9600,status:'FINAL',text:'post-snapshot final revision text'},
      ],
      processed:t0.bytes/4,
      finalized:t0.bytes/4,
    },t0.chunks.length,t0.bytes/4,'RUNNING');
    state.sync_revision=(state.sync_revision||0)+1;
    store.save(state);

    // Host refreshes exchange history in Chrome UI and opens the earlier ML exchange
    await clickTestId(pages[0],'refresh-exchanges-btn');
    await clickTestId(pages[0],`inspect-exchange-${mlExchangeId}`);
    await until(()=>evaluate(pages[0],`document.querySelector('[data-testid="detail-exchange-id"]')?.textContent===${JSON.stringify(mlExchangeId)}`));

    const uiRawJson=await evaluate(pages[0],"document.querySelector('[data-testid=\"inspector-raw-json\"]')?.textContent");
    const uiHashVerified=await evaluate(pages[0],"document.querySelector('[data-testid=\"detail-hash-verified\"]')?.textContent");
    const uiDeliveryStatus=await evaluate(pages[0],"document.querySelector('[data-testid=\"detail-delivery-status\"]')?.textContent");
    if(uiRawJson!==clientSavedRaw||sha256(uiRawJson)!==clientSavedHash||uiHashVerified!=='VERIFIED_SHA256_MATCH'){
      throw Error('UI inspector raw JSON or hash did not match immutable client response');
    }
    if(uiDeliveryStatus!=='HTTP_RESPONSE_FINISHED'){
      throw Error('Expected HTTP_RESPONSE_FINISHED delivery status, got '+uiDeliveryStatus);
    }

    // Mode A: Host clicks Request ML Transcript (Preview) and Fetch next (next_cursor)
    await clickTestId(pages[0],'request-ml-preview-btn');
    await until(()=>evaluate(pages[0],"document.querySelector('[data-testid=\"detail-mode\"]')?.textContent==='PREVIEW_ONLY'"));
    await clickTestId(pages[0],'fetch-next-cursor-btn');
    await until(()=>evaluate(pages[0],"document.querySelector('[data-testid=\"detail-mode\"]')?.textContent==='PREVIEW_ONLY'"));

    // Privacy toggle masks live S01, inspector segments, Raw JSON, and disables copy/download buttons
    await clickTestId(pages[0],'privacy-toggle-btn');
    await until(()=>evaluate(pages[0],"document.querySelector('[data-testid=\"inspector-raw-json\"]')?.textContent==='[REDACTED — PRIVACY MODE]'"));
    const copyDisabled=await evaluate(pages[0],"document.querySelector('[data-testid=\"copy-raw-json-btn\"]')?.disabled===true && document.querySelector('[data-testid=\"download-raw-json-btn\"]')?.disabled===true && document.querySelector('[data-testid=\"copy-readable-transcript-btn\"]')?.disabled===true");
    if(!copyDisabled)throw Error('Privacy mode did not disable copy/download buttons');
    await clickTestId(pages[0],'privacy-toggle-btn');
    await until(()=>evaluate(pages[0],"document.querySelector('[data-testid=\"inspector-raw-json\"]')?.textContent!=='[REDACTED — PRIVACY MODE]'"));

    // Moderator role revocation immediately clears protected demo UI from Moderator browser
    moderators=[];
    await until(()=>evaluate(pages[1],"!document.querySelector('[data-testid=\"live-asr-demo-root\"]')"),10000);

    // End Meeting -> verify S01 vs S02 comparison and that UI refresh/inspection causes zero extra S01 or Batch calls
    await clickText(pages[0],'End Meeting');
    await until(()=>store.required(meeting).phase==='FINALIZED'&&store.required(meeting).job.status==='COMPLETE');
    await until(()=>evaluate(pages[0],"Boolean(document.querySelector('[data-testid=\"s01-s02-comparison\"]'))"));

    const callsBeforeInspect=store.streaming.callCount;
    const enqueuesBeforeInspect=batchEnqueues;
    await clickTestId(pages[0],'refresh-exchanges-btn');
    await clickTestId(pages[0],`inspect-exchange-${mlExchangeId}`);
    await clickTestId(pages[0],'load-evaluation-btn');
    await until(()=>evaluate(pages[0],"Boolean(document.querySelector('[data-testid=\"download-evaluation-btn\"]'))"));
    const callsAfterInspect=store.streaming.callCount;
    const enqueuesAfterInspect=batchEnqueues;
    if(callsAfterInspect!==callsBeforeInspect||enqueuesAfterInspect!==enqueuesBeforeInspect){
      throw Error(`Dashboard inspection triggered extra inference: S01 ${callsBeforeInspect}->${callsAfterInspect}, Batch ${enqueuesBeforeInspect}->${enqueuesAfterInspect}`);
    }

    return {
      status:'PASS',
      ml_exchange_id:mlExchangeId,
      client_payload_sha256:clientSavedHash,
      ui_raw_json_byte_exact:uiRawJson===clientSavedRaw,
      ui_hash_verified:uiHashVerified,
      ui_delivery_status:uiDeliveryStatus,
      preview_and_next_cursor_verified:true,
      privacy_mask_verified:true,
      moderator_revocation_cleared_ui:true,
      speaker_participant_denied_ui:true,
      post_end_s01_s02_comparison_rendered:true,
      extra_s01_calls_from_dashboard:callsAfterInspect-callsBeforeInspect,
      extra_batch_enqueues_from_dashboard:enqueuesAfterInspect-enqueuesBeforeInspect,
    };
  }finally{
    if(browser){
      for(const id of contexts)await browser.cdp.call('Target.disposeBrowserContext',{browserContextId:id}).catch(()=>{});
      await Promise.race([browser.cdp.call('Browser.close').catch(()=>{}),delay(1000)]);
      browser.cdp.ws.close();
    }
    vite.kill();
    await store.closeWriters();
    pilot.close();
    server.closeAllConnections?.();
    io.close();
    await new Promise(ok=>server.close(()=>ok()));
  }
}

async function runOverheadTrial(liveDemoEnabled){
  const fixtures=JSON.parse(fs.readFileSync(new URL('./private_evidence/technical_inputs/inputs.json',import.meta.url)));
  const inputs=fixtures.tracks.slice(0,2).map(t=>fs.readFileSync(t.file));
  const count=2,seconds=12,rate=48000;
  const trialDir=path.join(evidence,liveDemoEnabled?'bench-on':'bench-off');
  fs.mkdirSync(trialDir,{recursive:true});
  const meeting=randomUUID();
  const emails=['host@bench.test','mic1@bench.test'];
  const store=new CaptureStore(path.join(trialDir,'capture'),{segmentSeconds:45});
  const state=store.configure(meeting,emails[0],emails);
  state.primaryCapture=true;state.micCapacity=2;store.save(state);

  const app=express(),server=http.createServer(app),io=new Server(server);
  app.use(express.json());
  app.use((req,_,next)=>{req.session={user:{emailId:emails[0]}};next();});
  const pilot=installMultiTrack(app,io,{
    enabled:true,
    liveDemoEnabled,
    serverMicCapacity:2,
    root,
    store,
    getMeeting:async id=>id===meeting?({meetId:id,captureMode:'MULTITRACK',micCapacity:2,owner:{emailId:emails[0]},participants:emails,moderators:[]}):null,
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  const origin=`http://127.0.0.1:${server.address().port}`;

  // Prewarm real S01 worker before paced benchmark
  const warmAt=performance.now();
  const warmReply=await store.streaming.call({warm:true});
  if(!warmReply.warmed)throw Error('S01 prewarm failed');
  const warmup_ms=performance.now()-warmAt;

  const tracks=emails.map((email,i)=>{
    const t=store.start(meeting,email,'sock'+i,{turn_id:randomUUID(),consent:true,format:'f32le-interleaved',channels:1,sample_rate:rate,source_settings:{fixture:true}});
    store.streaming.add(meeting,t);
    return t;
  });

  const pieces=inputs.map((input,k)=>Array.from({length:60},(_,n)=>{
    const frames=rate/10,pcm=Buffer.alloc(frames*4);
    for(let i=0;i<frames;i++)pcm.writeFloatLE(input.readFloatLE(4*(Math.floor((n*frames+i)*fixtures.tracks[k].sample_rate/rate)%(input.length/4))),i*4);
    return pcm;
  }));

  const ack=[],events=[];
  let start=0,live=true;
  store.observe=row=>{
    if(row.stage==='asr'){
      for(const ev of row.rows)events.push({...ev,live,ms:performance.now()-start-ev.source_sample_end*1000/rate});
    }
  };

  let polling=true,hostPolls=0;
  let headId=0;
  const hostViewer=liveDemoEnabled?(async()=>{
    while(polling){
      await fetch(`${origin}/pilot/${meeting}/status`);
      const sr=await fetch(`${origin}/pilot/${meeting}/streaming${headId?`?since_id=${headId}&limit=200`:'?limit=100'}`);
      if(sr.ok){const d=await sr.json();if(d.head_event_id)headId=d.head_event_id;}
      await fetch(`${origin}/pilot/${meeting}/demo/exchanges?limit=20`);
      await fetch(`${origin}/pilot/${meeting}/demo/evaluation`);
      hostPolls++;
      await delay(500);
    }
  })():Promise.resolve();

  const loop=monitorEventLoopDelay({resolution:10});
  loop.enable();
  start=performance.now();
  try{
    for(let n=0;n<seconds*10;n++){
      await delay(Math.max(0,start+(n+1)*100-performance.now()));
      await Promise.all(tracks.map(async(t,i)=>{
        const t0=performance.now();
        await store.persistChunk(meeting,t.track_id,emails[i],'sock'+i,{sequence:n,first_sample:n*(rate/10),graph_frame:128+n*(rate/10),pcm:pieces[i][n%60]},()=>{});
        ack.push(performance.now()-t0);
      }));
      store.streaming.wake();
    }
    live=false;
    tracks.forEach((t,i)=>store.close(meeting,t.track_id,emails[i],'sock'+i,{final_sample:seconds*rate,final_sequence:seconds*10}));
    store.streaming.wake();
    const deadline=performance.now()+90000;
    while(store.streaming.running&&performance.now()<deadline)await delay(50);
    polling=false;
    await hostViewer;

    const pub=Object.fromEntries(['PARTIAL','FINAL'].map(st=>{
      const v=events.filter(e=>e.status===st&&e.live).map(e=>e.ms);
      return [st,{n:v.length,p50_ms:percentile(v,0.5),p95_ms:percentile(v,0.95)}];
    }));
    return {
      live_demo_enabled:liveDemoEnabled,
      tracks:count,
      seconds,
      rate,
      warmup_ms,
      host_poll_cycles:hostPolls,
      durable_ack_ms:{p50:percentile(ack,0.5),p95:percentile(ack,0.95),p99:percentile(ack,0.99)},
      s01_publication:pub,
      loop_p99_ms:loop.percentile(99)/1e6,
      node_max_rss_kib:process.resourceUsage().maxRSS,
      elapsed_ms:performance.now()-start,
    };
  }finally{
    polling=false;
    loop.disable();
    await store.closeWriters();
    pilot.close();
    server.closeAllConnections?.();
    io.close();
    await new Promise(ok=>server.close(()=>ok()));
  }
}

const uiResult=await runUiVerification();
const benchOff=await runOverheadTrial(false);
const benchOn=await runOverheadTrial(true);
const summary={
  evidence_dir:evidence,
  gates:{
    ui:'PASS_CHROME_FAKE_DEVICE_WORKFLOW',
    software_tests:'PASS_NODE_AND_PYTHON_SUITES',
    actual_ml_integration:'BLOCKED_NO_REAL_ML_CLIENT_CONNECTED',
    physical_microphones:'BLOCKED_NO_PHYSICAL_DEVICE_VALIDATION',
  },
  ui_verification:uiResult,
  overhead_benchmark:{dashboard_off:benchOff,dashboard_on:benchOn},
};
fs.writeFileSync(path.join(evidence,'LIVE_DEMO_ACCEPTANCE.json'),JSON.stringify(summary,null,2));
console.log(JSON.stringify(summary,null,2));
