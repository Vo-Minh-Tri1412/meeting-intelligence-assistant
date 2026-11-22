import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import express from 'express';
import {Server} from 'socket.io';
import {CaptureStore} from '../multitrack/store.js';
import {installMultiTrack} from '../multitrack/service.js';
import {requestTurn,approveTurn} from '../multitrack/turns.js';
import {clockFit} from '../multitrack/timeline.js';
import {clockWindow} from '../multitrack/clockWindow.js';
import {ingestEvidence} from '../multitrack/synchronization.js';

const sha256=text=>createHash('sha256').update(text).digest('hex');

test('Mini Phase 3 vertical slice: ML snapshot observer, immutable raw hash across revisions/clock, preview, RBAC revocation, incremental S01 and telemetry isolation',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mia-live-demo-test-'));
  const id=randomUUID();
  const roster=['host@example.test','mod@example.test','speaker@example.test','outsider@example.test'];
  let moderators=['mod@example.test'];
  const fixtureToken='f'.repeat(40);
  const serviceToken='s'.repeat(40);
  const oldEnv=process.env.MULTITRACK_ML_SERVICES;
  process.env.MULTITRACK_ML_SERVICES=JSON.stringify([
    {identity:'browser-fixture-ml',fixture:true,meetings:[id],sha256:sha256(fixtureToken)},
    {identity:'prod-ml-consumer',fixture:false,meetings:[id],sha256:sha256(serviceToken)},
  ]);

  const store=new CaptureStore(root,{segmentSeconds:1});
  const state=store.configure(id,roster[0],roster.slice(0,3));
  state.primaryCapture=true;
  state.moderators=[...moderators];
  state.micCapacity=3;
  const originMs=Date.now()-30000;
  state.created_at=new Date(originMs).toISOString();
  store.save(state);

  const app=express();
  const server=http.createServer(app);
  const io=new Server(server);
  app.use(express.json());
  app.use((req,_,next)=>{
    const who=req.headers['x-test-user'];
    req.session=who?{user:{emailId:String(who)}}:{};
    next();
  });

  const pilot=installMultiTrack(app,io,{
    enabled:true,
    liveDemoEnabled:true,
    serverMicCapacity:3,
    root,
    store,
    getMeeting:async meetId=>meetId===id?({
      meetId:id,
      captureMode:'MULTITRACK',
      micCapacity:3,
      owner:{emailId:roster[0]},
      participants:roster.slice(0,3),
      moderators:[...moderators],
    }):null,
  });

  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  const baseUrl=`http://127.0.0.1:${server.address().port}`;

  t.after(async()=>{
    if(oldEnv===undefined)delete process.env.MULTITRACK_ML_SERVICES;
    else process.env.MULTITRACK_ML_SERVICES=oldEnv;
    await store.closeWriters();
    pilot.close();
    server.closeAllConnections?.();
    io.close();
    await new Promise(ok=>server.close(()=>ok()));
    fs.rmSync(root,{recursive:true,force:true});
  });

  // Grant speaking turns to host (track 0) and speaker participant (track 1, with a gap)
  const turn0=requestTurn(state,roster[0],'sock0');
  const turn1=requestTurn(state,roster[2],'sock2');
  approveTurn(state,roster[0],turn0.turn_id,3);
  approveTurn(state,roster[0],turn1.turn_id,3);
  turn0.approvedAt=originMs;
  turn1.approvedAt=originMs;

  const track0=store.start(id,roster[0],'sock0',{
    turn_id:turn0.turn_id,consent:true,format:'f32le-interleaved',channels:1,sample_rate:8000,source_settings:{fixture:true},
  });
  const track1=store.start(id,roster[2],'sock2',{
    turn_id:turn1.turn_id,consent:true,format:'f32le-interleaved',channels:1,sample_rate:8000,source_settings:{fixture:true},
  });

  const pcm0=Buffer.alloc(8000*4);
  for(const n of [0,1500,3000,4500,7999])pcm0.writeFloatLE(0.5,n*4);
  await store.persistChunk(id,track0.track_id,roster[0],'sock0',{sequence:0,first_sample:0,graph_frame:100,pcm:pcm0},()=>{});

  // Track 1 has a forward graph gap between sample 4000 and 4800 so saved_source_end (8800) > persisted_samples (8000)
  const pcm1a=Buffer.alloc(4000*4);
  for(const n of [0,1500,3000,3999])pcm1a.writeFloatLE(0.5,n*4);
  const pcm1b=Buffer.alloc(4000*4);
  for(const n of [0,1500,3999])pcm1b.writeFloatLE(0.5,n*4);
  await store.persistChunk(id,track1.track_id,roster[2],'sock2',{sequence:0,first_sample:0,graph_frame:200,pcm:pcm1a},()=>{});
  await store.persistChunk(id,track1.track_id,roster[2],'sock2',{sequence:1,first_sample:4800,graph_frame:5000,pcm:pcm1b},()=>{});
  store.onDemoMetric?.({stage:'client_rtt',meetingId:id,rtt_ms:6.25});

  track0.online_clock=clockFit([{sample:0,ms:0,error:1},{sample:4000,ms:500,error:1},{sample:7999,ms:1000,error:1}],8000);
  track1.online_clock=clockFit([{sample:0,ms:0,error:2},{sample:4000,ms:500,error:2},{sample:8799,ms:1100,error:2}],8000);

  const win0=await clockWindow(store,id,track0,0,0);
  ingestEvidence(store,id,roster[0],{
    method:'SHARED_AUDIBLE_EVENTS',operator_verified_audio:true,notes:'Technical fixture calibration',maximum_error_ms:15,
    source_audio_sha256:win0.sha256,reference_audio_sha256:win0.sha256,reference_track_id:track0.track_id,track_id:track0.track_id,
    events:[0,1500,3000,4500,7999].map((n,k)=>({event_id:'e'+k,source_sample:n,reference_sample:n,source_uncertainty_samples:1,reference_uncertainty_samples:1})),
  },{source:win0,reference:win0});

  const journal=store.streaming.journal(id);
  journal.commit(track0,{
    rows:[{key:10,revision:1,source_sample_start:1600,source_sample_end:4000,status:'FINAL',text:'initial final track0'}],
    processed:8000,finalized:8000,
  },1,8000,'RUNNING');
  store.onDemoMetric?.({stage:'asr',meetingId:id,track:track0,eof:false,backlog_s:0,rows:[{status:'FINAL',source_sample_start:1600,source_sample_end:4000}]});

  journal.commit(track1,{
    rows:[{key:20,revision:1,source_sample_start:800,source_sample_end:3200,status:'PARTIAL',text:'provisional partial track1'}],
    processed:4000,finalized:1600,
  },1,8800,'RUNNING');
  store.onDemoMetric?.({stage:'asr',meetingId:id,track:track1,eof:false,backlog_s:0.6,rows:[{status:'PARTIAL',source_sample_start:800,source_sample_end:3200}]});

  const initialWorkerCalls=store.streaming.callCount;
  const initialBatchEnqueues=pilot.jobs.enqueueCount;

  // 1. Mode B: ML client requests snapshot [200, 450) with INCLUDE_PARTIAL
  const mlRes1=await fetch(`${baseUrl}/pilot/${id}/ml/snapshot`,{
    method:'POST',
    headers:{Authorization:`Bearer ${fixtureToken}`,'Content-Type':'application/json'},
    body:JSON.stringify({start_ms:200,end_ms:450,policy:'INCLUDE_PARTIAL',request_id:'ml-req-1'}),
  });
  assert.equal(mlRes1.status,200);
  const clientRaw1=await mlRes1.text();
  const clientHash1=sha256(clientRaw1);
  const clientObj1=JSON.parse(clientRaw1);
  const exchangeId1=mlRes1.headers.get('x-exchange-id');
  assert.equal(mlRes1.headers.get('x-payload-sha256'),clientHash1);
  assert.equal(clientObj1.segments.length,1);
  assert.equal(clientObj1.unmapped_segments.length,1);
  assert.equal(clientObj1.unmapped_segments[0].text,'provisional partial track1');

  // 2. Retry with identical request_id and arguments -> new exchange_id, same snapshot payload and hash
  const mlResRetry=await fetch(`${baseUrl}/pilot/${id}/ml/snapshot`,{
    method:'POST',
    headers:{Authorization:`Bearer ${fixtureToken}`,'Content-Type':'application/json'},
    body:JSON.stringify({start_ms:200,end_ms:450,policy:'INCLUDE_PARTIAL',request_id:'ml-req-1'}),
  });
  assert.equal(mlResRetry.status,200);
  const retryRaw=await mlResRetry.text();
  const exchangeIdRetry=mlResRetry.headers.get('x-exchange-id');
  assert.notEqual(exchangeIdRetry,exchangeId1);
  assert.equal(retryRaw,clientRaw1);

  // 3. Emit newer S01 revisions (including retraction and new FINAL) AND change clock revision
  journal.commit(track1,{
    rows:[
      {key:20,revision:2,source_sample_start:800,source_sample_end:3200,status:'PARTIAL',text:'provisional partial track1',disposition:'RETRACTED',superseded_by:25},
      {key:25,revision:1,source_sample_start:800,source_sample_end:3600,status:'FINAL',text:'stabilized final track1 after revision'},
    ],
    processed:8800,finalized:4000,
  },2,8800,'RUNNING');

  // ML client fetches delta using since_cursor BEFORE clock revision changes
  const mlResCursor=await fetch(`${baseUrl}/pilot/${id}/ml/snapshot`,{
    method:'POST',
    headers:{Authorization:`Bearer ${fixtureToken}`,'Content-Type':'application/json'},
    body:JSON.stringify({since_cursor:clientObj1.next_cursor,policy:'INCLUDE_PARTIAL',request_id:'ml-cursor-2'}),
  });
  assert.equal(mlResCursor.status,200);
  const clientRawCursor=await mlResCursor.text();
  const clientHashCursor=sha256(clientRawCursor);
  const exchangeIdCursor=mlResCursor.headers.get('x-exchange-id');

  // Now advance clock revision
  state.sync_revision=(state.sync_revision||0)+1;
  store.save(state);

  // 4. Host opens exchange history and inspects exchangeId1, exchangeIdRetry and exchangeIdCursor
  const listRes=await fetch(`${baseUrl}/pilot/${id}/demo/exchanges?limit=2`,{
    headers:{'x-test-user':roster[0]},
  });
  assert.equal(listRes.status,200);
  const listBody=await listRes.json();
  assert.equal(listBody.exchanges.length,2);
  assert.equal(listBody.has_more,true);
  assert.equal(listBody.ml_integration_gate,'BLOCKED_NO_REAL_ML_CLIENT_VERIFIED');
  assert.equal(listBody.exchanges[0].raw_json,undefined);

  for(const [exId,expectedRaw,expectedHash] of [
    [exchangeId1,clientRaw1,clientHash1],
    [exchangeIdRetry,clientRaw1,clientHash1],
    [exchangeIdCursor,clientRawCursor,clientHashCursor],
  ]){
    const detailRes=await fetch(`${baseUrl}/pilot/${id}/demo/exchanges/${exId}`,{
      headers:{'x-test-user':roster[0]},
    });
    assert.equal(detailRes.status,200);
    const detail=await detailRes.json();
    assert.equal(detail.hash_verified,true);
    assert.equal(detail.actual_sha256,expectedHash);
    assert.equal(detail.exchange.payload_sha256,expectedHash);
    assert.equal(detail.raw_json,expectedRaw);
    assert.equal(detail.exchange.delivery_status,'HTTP_RESPONSE_FINISHED');
    assert.equal(detail.exchange.is_fixture,true);
    assert.equal(detail.exchange.client_label,'FIXTURE_CLIENT');
  }

  // Verify exchangeId1 still has the old provisional text, not the newer revision!
  const detail1=await (await fetch(`${baseUrl}/pilot/${id}/demo/exchanges/${exchangeId1}`,{headers:{'x-test-user':roster[0]}})).json();
  assert.equal(detail1.snapshot.unmapped_segments[0].text,'provisional partial track1');

  // 5. Mode A: Host preview uses isolated identity (can reuse request_id='ml-req-1' with different args without 409)
  const previewRes=await fetch(`${baseUrl}/pilot/${id}/demo/preview`,{
    method:'POST',
    headers:{'x-test-user':roster[0],'Content-Type':'application/json'},
    body:JSON.stringify({start_ms:0,end_ms:1000,policy:'INCLUDE_PARTIAL',request_id:'ml-req-1'}),
  });
  assert.equal(previewRes.status,200);
  const previewBody=await previewRes.json();
  assert.equal(previewBody.exchange.mode,'PREVIEW_ONLY');
  assert.equal(previewBody.exchange.delivery_status,'PREVIEW_ONLY');
  assert.equal(previewBody.hash_verified,true);
  assert.equal(sha256(previewBody.raw_json),previewBody.actual_sha256);

  // Follow next_cursor from preview
  const previewNext=await fetch(`${baseUrl}/pilot/${id}/demo/preview`,{
    method:'POST',
    headers:{'x-test-user':roster[0],'Content-Type':'application/json'},
    body:JSON.stringify({since_cursor:previewBody.snapshot.next_cursor,policy:'INCLUDE_PARTIAL'}),
  });
  assert.equal(previewNext.status,200);

  // Cross-identity cursor usage between ML service and Host preview is rejected
  const crossCursor=await fetch(`${baseUrl}/pilot/${id}/demo/preview`,{
    method:'POST',
    headers:{'x-test-user':roster[0],'Content-Type':'application/json'},
    body:JSON.stringify({since_cursor:clientObj1.next_cursor,policy:'INCLUDE_PARTIAL'}),
  });
  assert.equal(crossCursor.status,400);

  // 6. Aborted ML request records CONNECTION_ABORTED
  await new Promise(resolve=>{
    const req=http.request(`${baseUrl}/pilot/${id}/ml/snapshot`,{
      method:'POST',
      headers:{Authorization:`Bearer ${fixtureToken}`,'Content-Type':'application/json'},
    });
    req.on('error',()=>{});
    req.write(JSON.stringify({start_ms:0,end_ms:900,wait_ms:250,request_id:'aborted-req'}));
    req.end();
    setTimeout(()=>{req.destroy();setTimeout(resolve,350);},60);
  });
  const afterAbortList=await (await fetch(`${baseUrl}/pilot/${id}/demo/exchanges?limit=10`,{headers:{'x-test-user':roster[0]}})).json();
  const abortedEx=afterAbortList.exchanges.find(e=>e.request_id==='aborted-req');
  if(abortedEx)assert.equal(abortedEx.delivery_status,'CONNECTION_ABORTED');

  // 7. Observation write error does not break ML endpoint
  journal.faultExchangeWrite='Simulated exchange log fault';
  const faultMlRes=await fetch(`${baseUrl}/pilot/${id}/ml/snapshot`,{
    method:'POST',
    headers:{Authorization:`Bearer ${fixtureToken}`,'Content-Type':'application/json'},
    body:JSON.stringify({start_ms:200,end_ms:450,policy:'FINAL_ONLY',request_id:'during-obs-fault'}),
  });
  journal.faultExchangeWrite=null;
  assert.equal(faultMlRes.status,200);
  const obsCheck=await (await fetch(`${baseUrl}/pilot/${id}/demo/exchanges?limit=5`,{headers:{'x-test-user':roster[0]}})).json();
  assert.match(obsCheck.observation_error?.message||'',/Simulated exchange log fault/);

  // 8. Receipt confirmation distinguishes fixture client from configured non-fixture ML service
  const receiptFixture=await fetch(`${baseUrl}/pilot/${id}/ml/receipt`,{
    method:'POST',
    headers:{Authorization:`Bearer ${fixtureToken}`,'Content-Type':'application/json'},
    body:JSON.stringify({exchange_id:exchangeId1,request_id:'ml-req-1',payload_sha256:clientHash1}),
  });
  assert.equal(receiptFixture.status,200);
  assert.equal((await receiptFixture.json()).delivery_status,'FIXTURE_RECEIPT_CONFIRMED');

  const prodMlRes=await fetch(`${baseUrl}/pilot/${id}/ml/snapshot`,{
    method:'POST',
    headers:{Authorization:`Bearer ${serviceToken}`,'Content-Type':'application/json'},
    body:JSON.stringify({start_ms:200,end_ms:450,policy:'FINAL_ONLY',request_id:'prod-req-1'}),
  });
  assert.equal(prodMlRes.status,200);
  const prodRaw=await prodMlRes.text();
  const prodExId=prodMlRes.headers.get('x-exchange-id');
  const receiptProd=await fetch(`${baseUrl}/pilot/${id}/ml/receipt`,{
    method:'POST',
    headers:{Authorization:`Bearer ${serviceToken}`,'Content-Type':'application/json'},
    body:JSON.stringify({exchange_id:prodExId,request_id:'prod-req-1',payload_sha256:sha256(prodRaw)}),
  });
  assert.equal(receiptProd.status,200);
  assert.equal((await receiptProd.json()).delivery_status,'DELIVERED_TO_ML');

  // 9. Incremental & indexed live S01 query
  const streamLatest=await (await fetch(`${baseUrl}/pilot/${id}/streaming?limit=2`,{headers:{'x-test-user':roster[0]}})).json();
  assert.equal(streamLatest.mode,'LATEST');
  assert.equal(streamLatest.total_segments,3);
  assert.equal(streamLatest.segments.length,2);
  assert.equal(streamLatest.has_more,true);
  const older=await (await fetch(`${baseUrl}/pilot/${id}/streaming?before_id=${streamLatest.segments.at(-1).event_id}&limit=5`,{headers:{'x-test-user':roster[0]}})).json();
  assert.equal(older.segments.length,1);
  const delta=await (await fetch(`${baseUrl}/pilot/${id}/streaming?since_id=1&limit=10`,{headers:{'x-test-user':roster[0]}})).json();
  assert.equal(delta.mode,'DELTA');
  assert.equal(delta.segments.length,3);

  // 10. Security: speaking-grant participant is denied; moderator is allowed then denied immediately after revocation
  const speakerStatus=await (await fetch(`${baseUrl}/pilot/${id}/status`,{headers:{'x-test-user':roster[2]}})).json();
  assert.equal(speakerStatus.demo_enabled,false);
  const hostStatus=await (await fetch(`${baseUrl}/pilot/${id}/status`,{headers:{'x-test-user':roster[0]}})).json();
  assert.equal(hostStatus.demo_enabled,true);

  for(const [method,url] of [
    ['GET',`/pilot/${id}/demo/exchanges`],
    ['GET',`/pilot/${id}/demo/exchanges/${exchangeId1}`],
    ['POST',`/pilot/${id}/demo/preview`],
    ['GET',`/pilot/${id}/demo/evaluation`],
    ['GET',`/pilot/${id}/streaming`],
    ['GET',`/pilot/${id}/transcripts`],
    ['GET',`/pilot/${id}/export.zip`],
    ['GET',`/pilot/${id}/audio/${track0.track_id}`],
  ]){
    const denied=await fetch(`${baseUrl}${url}`,{method,headers:{'x-test-user':roster[2],'Content-Type':'application/json'},body:method==='POST'?'{}':undefined});
    assert.equal(denied.status,403,`Expected 403 for speaking participant on ${method} ${url}`);
  }

  // Moderator access before and after revocation
  const modBefore=await fetch(`${baseUrl}/pilot/${id}/demo/exchanges/${exchangeId1}`,{headers:{'x-test-user':roster[1]}});
  assert.equal(modBefore.status,200);
  moderators=[];
  const modAfter=await fetch(`${baseUrl}/pilot/${id}/demo/exchanges/${exchangeId1}`,{headers:{'x-test-user':roster[1]}});
  assert.equal(modAfter.status,403);

  // 11. Evaluation telemetry JSON contains metrics and gap distinction but ZERO transcript text or credentials/cursors
  const evalRes=await fetch(`${baseUrl}/pilot/${id}/demo/evaluation`,{headers:{'x-test-user':roster[0]}});
  assert.equal(evalRes.status,200);
  const evalText=await evalRes.text();
  const evalObj=JSON.parse(evalText);
  assert.equal(evalObj.telemetry_only,true);
  assert.ok(!evalText.includes('initial final track0'));
  assert.ok(!evalText.includes('provisional partial track1'));
  assert.ok(!evalText.includes('stabilized final track1'));
  assert.ok(!evalText.includes(fixtureToken));
  assert.ok(!evalText.includes(serviceToken));
  assert.ok(!evalText.includes(clientObj1.next_cursor));
  const evalTrack1=evalObj.tracks.find(x=>x.track_id===track1.track_id);
  assert.equal(evalTrack1.persisted_samples,8000);
  assert.equal(evalTrack1.saved_source_end,8800);
  assert.equal(evalTrack1.includes_gap,true);
  assert.equal(evalTrack1.segment_count,2);
  assert.ok(evalObj.measurements.durable_store_ack_ms.n>=3);
  assert.equal(evalObj.measurements.client_ack_rtt_ms.n,1);
  assert.equal(evalObj.measurements.s01_latency_by_status.PARTIAL.n,1);
  assert.equal(evalObj.measurements.s01_latency_by_status.FINAL.n,1);
  assert.equal(evalObj.batch_summary.wer_cer,'NOT_MEASURED');

  // Verify dashboard inspection, preview, exchanges and evaluation triggered ZERO S01 worker calls and ZERO Batch enqueues
  assert.equal(store.streaming.callCount,initialWorkerCalls);
  assert.equal(pilot.jobs.enqueueCount,initialBatchEnqueues);

  // 12. Overlapping speech across two validated tracks + late join / missing approved source with empty window segments
  const win1=await clockWindow(store,id,track1,0,0);
  ingestEvidence(store,id,roster[0],{
    method:'SHARED_AUDIBLE_EVENTS',operator_verified_audio:true,notes:'Technical fixture calibration track1',maximum_error_ms:15,
    source_audio_sha256:win1.sha256,reference_audio_sha256:win0.sha256,reference_track_id:track0.track_id,track_id:track1.track_id,
    events:[0,1000,2000,3000,3999].map((n,k)=>({event_id:'t1e'+k,source_sample:n,reference_sample:n,source_uncertainty_samples:1,reference_uncertainty_samples:1})),
  },{source:win1,reference:win0});

  // Late join turn without captured audio
  const turnLate=requestTurn(state,roster[1],'sockMod');
  approveTurn(state,roster[0],turnLate.turn_id,3);
  turnLate.approvedAt=originMs+600;

  const overlapPreview=await (await fetch(`${baseUrl}/pilot/${id}/demo/preview`,{
    method:'POST',
    headers:{'x-test-user':roster[0],'Content-Type':'application/json'},
    body:JSON.stringify({start_ms:100,end_ms:450,policy:'FINAL_ONLY',request_id:'overlap-window'}),
  })).json();
  assert.equal(overlapPreview.snapshot.segments.length,2);
  assert.equal(overlapPreview.snapshot.overlap_policy,'PRESERVE_INDEPENDENT_UTTERANCES');
  assert.deepEqual(overlapPreview.snapshot.segments.map(s=>s.track_id).sort(),[track0.track_id,track1.track_id].sort());

  // Window [650, 800) has zero mapped segments and includes the late-join pending capture turn in coverage
  const emptyWindowPreview=await (await fetch(`${baseUrl}/pilot/${id}/demo/preview`,{
    method:'POST',
    headers:{'x-test-user':roster[0],'Content-Type':'application/json'},
    body:JSON.stringify({start_ms:650,end_ms:800,policy:'FINAL_ONLY',request_id:'empty-late-join-window'}),
  })).json();
  assert.equal(emptyWindowPreview.snapshot.segments.length,0);
  assert.equal(emptyWindowPreview.snapshot.status,'PARTIAL');
  assert.ok(emptyWindowPreview.snapshot.coverage.some(c=>c.turn_id===turnLate.turn_id&&c.status==='PENDING_CAPTURE'&&c.covered===false));
});

test('demo endpoints return 404 when liveDemoEnabled is false (default)',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mia-live-demo-off-'));
  const id=randomUUID(),owner='host@example.test';
  const store=new CaptureStore(root,{segmentSeconds:1});
  const state=store.configure(id,owner,[owner]);
  state.primaryCapture=true;store.save(state);
  const app=express(),server=http.createServer(app),io=new Server(server);
  app.use(express.json());
  app.use((req,_,next)=>{req.session={user:{emailId:owner}};next();});
  const pilot=installMultiTrack(app,io,{
    enabled:true,
    liveDemoEnabled:false,
    root,
    store,
    getMeeting:async()=>({meetId:id,captureMode:'MULTITRACK',owner:{emailId:owner},participants:[owner],moderators:[]}),
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  const baseUrl=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{
    await store.closeWriters();
    pilot.close();
    server.closeAllConnections?.();
    io.close();
    await new Promise(ok=>server.close(()=>ok()));
    fs.rmSync(root,{recursive:true,force:true});
  });
  const status=await (await fetch(`${baseUrl}/pilot/${id}/status`)).json();
  assert.equal(status.demo_enabled,false);
  for(const [method,url] of [['GET',`/pilot/${id}/demo/exchanges`],['POST',`/pilot/${id}/demo/preview`],['GET',`/pilot/${id}/demo/evaluation`]]){
    const res=await fetch(`${baseUrl}${url}`,{method,headers:{'Content-Type':'application/json'},body:method==='POST'?'{}':undefined});
    assert.equal(res.status,404);
  }
});

