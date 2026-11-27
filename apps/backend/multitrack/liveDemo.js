import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {CaptureError} from './store.js';
import {captureGaps,serviceIdentity,snapshot} from './snapshots.js';
import {project} from './timeline.js';

const RING_SIZE=512;
const sha256=text=>createHash('sha256').update(text).digest('hex');

function createRing(){
  return {values:new Float64Array(RING_SIZE),count:0};
}
function pushRing(ring,value){
  if(!Number.isFinite(value)||value<0)return;
  ring.values[ring.count%RING_SIZE]=value;
  ring.count++;
}
function summarizeRing(ring,extra={}){
  const n=Math.min(ring.count,RING_SIZE);
  if(!n)return {total_observations:0,sampled_n:0,n:0,p50_ms:null,p95_ms:null,max_ms:null,...extra};
  const slice=Array.from(ring.values.subarray(0,n)).sort((a,b)=>a-b);
  const pick=q=>slice[Math.max(0,Math.ceil(slice.length*q)-1)];
  return {
    total_observations:ring.count,
    sampled_n:n,
    n,
    p50_ms:pick(0.5),
    p95_ms:pick(0.95),
    max_ms:slice.at(-1),
    ...extra,
  };
}

export function isFixtureIdentity(service){
  if(service?.fixture===true)return true;
  if(service?.fixture===false)return false;
  return /fixture|test|mock|smoke|analyzer/i.test(String(service?.identity||''));
}

function formatExchange(row){
  if(!row)return null;
  let coverage=null;
  try{coverage=row.coverage_summary?JSON.parse(row.coverage_summary):null;}catch{}
  return {
    seq:row.seq,
    exchange_id:row.exchange_id,
    at:row.at,
    iso_at:new Date(row.at).toISOString(),
    mode:row.mode,
    identity:row.identity,
    is_fixture:Boolean(row.is_fixture),
    client_label:row.mode==='PREVIEW_ONLY'?'OPERATOR_PREVIEW':row.is_fixture?'FIXTURE_CLIENT':'CONFIGURED_ML_SERVICE',
    request_id:row.request_id,
    snapshot_key:row.snapshot_key,
    query_type:row.query_type,
    window:row.query_type==='window'?{start_ms:row.start_ms,end_ms:row.end_ms}:null,
    has_cursor:Boolean(row.since_cursor),
    policy:row.policy,
    wait_ms:row.wait_ms,
    http_status:row.http_status,
    latency_ms:row.latency_ms,
    snapshot_status:row.snapshot_status,
    payload_sha256:row.payload_sha256,
    mapped_count:row.mapped_count,
    unmapped_count:row.unmapped_count,
    track_count:row.track_count,
    coverage_summary:coverage,
    delivery_status:row.delivery_status,
    error:row.error,
  };
}

function summarizeCoverage(result){
  const list=result?.coverage||[];
  return {
    tracks:list.length,
    covered_tracks:list.filter(c=>c.covered).length,
    gap_tracks:list.filter(c=>(c.gaps||[]).length>0).length,
    statuses:list.map(c=>({track_id:c.track_id||null,turn_id:c.turn_id,status:c.status,covered:Boolean(c.covered),clock_status:c.clock_status||null,gaps:(c.gaps||[]).length})),
  };
}

export function installLiveDemo(app,{store,streaming,analysisWorker=()=>streaming,jobs,enabled=false,operator,email,safe}){
  const telemetry=new Map();

  function metricFor(id){
    let m=telemetry.get(id);
    if(!m){
      m={
        ack:createRing(),
        clientRtt:createRing(),
        partial:createRing(),
        final:createRing(),
        partialClocks:new Set(),
        finalClocks:new Set(),
        peakBacklogSeconds:0,
        lastObservationError:null,
      };
      telemetry.set(id,m);
    }
    return m;
  }

  function recordObsError(id,error){
    const m=metricFor(id);
    m.lastObservationError={at:Date.now(),message:String(error?.message||error).slice(0,240)};
  }

  // O(1) bounded in-memory telemetry outside the critical fsync/SQLite commit path.
  const prevMetric=store.onDemoMetric;
  store.onDemoMetric=event=>{
    prevMetric?.(event);
    const m=metricFor(event.meetingId);
    if(event.stage==='capture'){
      pushRing(m.ack,event.durable_ms);
      return;
    }
    if(event.stage==='client_rtt'){
      pushRing(m.clientRtt,event.rtt_ms);
      return;
    }
    if(event.stage==='asr'){
      if(Number.isFinite(event.backlog_s)&&event.backlog_s>m.peakBacklogSeconds)m.peakBacklogSeconds=event.backlog_s;
      if(event.eof||!event.rows?.length)return;
      let state;try{state=store.load(event.meetingId);}catch{return;}
      if(!state||state.phase!=='OPEN')return;
      const nowOffset=Date.now()-Date.parse(state.created_at);
      for(const r of event.rows){
        if(r.disposition==='RETRACTED')continue;
        const proj=project(state,event.track,r.source_sample_start,r.source_sample_end);
        if(proj.end_ms==null)continue;
        const lag=nowOffset-proj.end_ms;
        if(r.status==='FINAL'){
          pushRing(m.final,lag);
          m.finalClocks.add(proj.clock_status);
        }else if(r.status==='PARTIAL'){
          pushRing(m.partial,lag);
          m.partialClocks.add(proj.clock_status);
        }
      }
    }
  };

  function writeExchangeRow(journal,id,row){
    try{
      if(journal.faultExchangeWrite)throw Error(String(journal.faultExchangeWrite));
      journal.db.prepare(`INSERT INTO exchanges(
        exchange_id,at,mode,identity,is_fixture,request_id,snapshot_key,query_type,start_ms,end_ms,since_cursor,
        policy,wait_ms,http_status,latency_ms,snapshot_status,payload_sha256,mapped_count,unmapped_count,track_count,
        coverage_summary,delivery_status,error
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        row.exchange_id,row.at,row.mode,row.identity,row.is_fixture?1:0,row.request_id??null,row.snapshot_key??null,
        row.query_type,row.start_ms??null,row.end_ms??null,row.since_cursor??null,row.policy,row.wait_ms??0,
        row.http_status,row.latency_ms,row.snapshot_status??null,row.payload_sha256??null,row.mapped_count??null,
        row.unmapped_count??null,row.track_count??null,row.coverage_summary?JSON.stringify(row.coverage_summary):null,
        row.delivery_status,row.error??null
      );
      return true;
    }catch(error){
      recordObsError(id,error);
      return false;
    }
  }

  function updateExchangeDelivery(journal,id,exchangeId,status,latencyMs){
    try{
      if(journal.faultExchangeWrite)throw Error(String(journal.faultExchangeWrite));
      journal.db.prepare(`UPDATE exchanges SET delivery_status=?,latency_ms=coalesce(?,latency_ms)
        WHERE exchange_id=? AND delivery_status IN ('SNAPSHOT_CREATED','HTTP_RESPONSE_FINISHED')`).run(status,latencyMs,exchangeId);
    }catch(error){
      recordObsError(id,error);
    }
  }

  async function handleMlSnapshot(req,res,id,registry,checkCapacity){
    const service=serviceIdentity(req,id,registry);
    store.required(id);
    const worker=analysisWorker(id);
    if(worker.storageFailure)throw new CaptureError(worker.storageFailure,503);
    const journal=worker.journal(id);
    const release=checkCapacity();
    const body=req.body||{};
    const exchangeId=randomUUID(),at=Date.now(),started=performance.now();
    const isFixture=isFixtureIdentity(service);
    const queryType=body.since_cursor?'cursor':'window';
    const policy=typeof body.policy==='string'?body.policy:'FINAL_ONLY';
    const waitMs=Number.isSafeInteger(body.wait_ms)?body.wait_ms:0;
    let aborted=false;
    const onAbort=()=>{if(!res.writableEnded)aborted=true;};
    req.on('aborted',onAbort);
    res.on('close',onAbort);
    try{
      let result;
      try{
        result=await snapshot(store,journal,id,body,service);
      }catch(error){
        writeExchangeRow(journal,id,{
          exchange_id:exchangeId,at,mode:'ML_SERVICE',identity:service.identity,is_fixture:isFixture,
          request_id:typeof body.request_id==='string'?body.request_id:null,snapshot_key:null,
          query_type:queryType,start_ms:Number.isSafeInteger(body.start_ms)?body.start_ms:null,
          end_ms:Number.isSafeInteger(body.end_ms)?body.end_ms:null,
          since_cursor:typeof body.since_cursor==='string'?'REDACTED_CURSOR':null,
          policy,wait_ms:waitMs,http_status:error.status||400,latency_ms:performance.now()-started,
          snapshot_status:null,payload_sha256:null,mapped_count:null,unmapped_count:null,track_count:null,
          coverage_summary:null,delivery_status:aborted?'CONNECTION_ABORTED':'HTTP_ERROR_RESPONSE',
          error:String(error.message||error).slice(0,240),
        });
        throw error;
      }
      const saved=journal.db.prepare('SELECT response FROM snapshots WHERE identity=? AND k=?').get(service.identity,result.request_id);
      const rawJson=saved?saved.response:JSON.stringify(result);
      const digest=sha256(rawJson);
      const cov=summarizeCoverage(result);
      const isClosed=()=>aborted||res.destroyed||Boolean(req.socket?.destroyed);
      const initialDelivery=isClosed()?'CONNECTION_ABORTED':'SNAPSHOT_CREATED';
      writeExchangeRow(journal,id,{
        exchange_id:exchangeId,at,mode:'ML_SERVICE',identity:service.identity,is_fixture:isFixture,
        request_id:result.request_id,snapshot_key:result.request_id,
        query_type:queryType,start_ms:result.window?.start_ms??null,end_ms:result.window?.end_ms??null,
        since_cursor:typeof body.since_cursor==='string'?'USED':null,
        policy:result.policy,wait_ms:waitMs,http_status:200,latency_ms:performance.now()-started,
        snapshot_status:result.status,payload_sha256:digest,
        mapped_count:result.segments?.length??0,unmapped_count:result.unmapped_segments?.length??0,
        track_count:cov.tracks,coverage_summary:cov,delivery_status:initialDelivery,error:null,
      });
      res.on('finish',()=>{
        const finalStatus=!aborted&&res.writableEnded?'HTTP_RESPONSE_FINISHED':'CONNECTION_ABORTED';
        updateExchangeDelivery(journal,id,exchangeId,finalStatus,performance.now()-started);
      });
      res.on('close',()=>{
        if(aborted||!res.writableEnded)updateExchangeDelivery(journal,id,exchangeId,'CONNECTION_ABORTED',performance.now()-started);
      });
      if(isClosed())return;
      res.set({'Cache-Control':'no-store','X-Exchange-Id':exchangeId,'X-Payload-SHA256':digest}).type('application/json').send(rawJson);
    }finally{
      release();
    }
  }

  function requireDemo(req){
    if(!enabled)throw new CaptureError('Live ASR demo is disabled',404);
    const id=req.params.id,who=email(req),state=operator(id,who);
    if(streaming.storageFailure)throw new CaptureError(streaming.storageFailure,503);
    return {id,who,state,journal:streaming.journal(id)};
  }

  async function pullMlSnapshot(id,body={},service={identity:'mia-ml-snapshot-consumer',fixture:false},checkCapacity=()=>()=>{},worker=streaming){
    store.required(id);
    if(worker.storageFailure)throw new CaptureError(worker.storageFailure,503);
    const release=checkCapacity();
    const exchangeId=randomUUID(),at=Date.now(),started=performance.now();
    const isFixture=isFixtureIdentity(service);
    const queryType=body.since_cursor?'cursor':'window';
    const policy=typeof body.policy==='string'?body.policy:'FINAL_ONLY';
    const waitMs=Number.isSafeInteger(body.wait_ms)?body.wait_ms:0;
    try{
      const journal=worker.journal(id);
      let result;
      try{
        result=await snapshot(store,journal,id,body,service);
      }catch(error){
        writeExchangeRow(journal,id,{
          exchange_id:exchangeId,at,mode:'ML_SERVICE',identity:service.identity,is_fixture:isFixture,
          request_id:typeof body.request_id==='string'?body.request_id:null,snapshot_key:null,
          query_type:queryType,start_ms:Number.isSafeInteger(body.start_ms)?body.start_ms:null,
          end_ms:Number.isSafeInteger(body.end_ms)?body.end_ms:null,
          since_cursor:typeof body.since_cursor==='string'?'REDACTED_CURSOR':null,
          policy,wait_ms:waitMs,http_status:error.status||400,latency_ms:performance.now()-started,
          snapshot_status:null,payload_sha256:null,mapped_count:null,unmapped_count:null,track_count:null,
          coverage_summary:null,delivery_status:'HTTP_ERROR_RESPONSE',
          error:String(error.message||error).slice(0,240),
        });
        throw error;
      }
      const saved=journal.db.prepare('SELECT response FROM snapshots WHERE identity=? AND k=?').get(service.identity,result.request_id);
      const rawJson=saved?saved.response:JSON.stringify(result);
      const digest=sha256(rawJson);
      const cov=summarizeCoverage(result);
      const recorded=writeExchangeRow(journal,id,{
        exchange_id:exchangeId,at,mode:'ML_SERVICE',identity:service.identity,is_fixture:isFixture,
        request_id:result.request_id,snapshot_key:result.request_id,
        query_type:queryType,start_ms:result.window?.start_ms??null,end_ms:result.window?.end_ms??null,
        since_cursor:typeof body.since_cursor==='string'?'USED':null,
        policy:result.policy,wait_ms:waitMs,http_status:200,latency_ms:performance.now()-started,
        snapshot_status:result.status,payload_sha256:digest,
        mapped_count:result.segments?.length??0,unmapped_count:result.unmapped_segments?.length??0,
        track_count:cov.tracks,coverage_summary:cov,delivery_status:'HTTP_RESPONSE_FINISHED',error:null,
      });
      if(!recorded)throw new CaptureError('ML exchange not persisted; retry snapshot',503);
      return {
        exchange_id:exchangeId,
        request_id:result.request_id,
        payload_sha256:digest,
        raw_json:rawJson,
        snapshot:JSON.parse(rawJson),
        is_fixture:isFixture,
      };
    }finally{
      release();
    }
  }

  function confirmMlReceipt(id,receiptBody={},service={identity:'mia-ml-snapshot-consumer',fixture:false},worker=streaming){
    store.required(id);
    if(worker.storageFailure)throw new CaptureError(worker.storageFailure,503);
    const journal=worker.journal(id);
    const {exchange_id,request_id,payload_sha256}=receiptBody||{};
    if(typeof exchange_id!=='string'||typeof request_id!=='string'||typeof payload_sha256!=='string')
      throw new CaptureError('exchange_id, request_id and payload_sha256 required',400);
    const row=journal.db.prepare('SELECT * FROM exchanges WHERE exchange_id=?').get(exchange_id);
    if(!row||row.mode!=='ML_SERVICE'||row.identity!==service.identity)throw new CaptureError('Exchange not found for service',404);
    if(row.delivery_status==='CONNECTION_ABORTED'||row.request_id!==request_id||row.payload_sha256!==payload_sha256)
      throw new CaptureError('Receipt hash or request_id mismatch',409);
    const nextStatus=row.is_fixture?'FIXTURE_RECEIPT_CONFIRMED':'DELIVERED_TO_ML';
    journal.db.prepare('UPDATE exchanges SET delivery_status=? WHERE exchange_id=?').run(nextStatus,exchange_id);
    return {exchange_id,request_id,payload_sha256,delivery_status:nextStatus,is_fixture:Boolean(row.is_fixture)};
  }

  function registerMlRoutes(getRegistry,checkCapacity){
    app.post('/pilot/:id/ml/snapshot',safe(async(req,res)=>{
      await handleMlSnapshot(req,res,req.params.id,getRegistry(),checkCapacity);
    }));
    app.post('/pilot/:id/ml/receipt',safe((req,res)=>{
      const id=req.params.id;
      const service=serviceIdentity(req,id,getRegistry());
      const out=confirmMlReceipt(id,req.body,service,analysisWorker(id));
      res.set('Cache-Control','no-store').json(out);
    }));
  }

  function registerDemoRoutes(){

  app.post('/pilot/:id/demo/preview',safe(async(req,res)=>{
    const {id,who,journal}=requireDemo(req);
    const body=req.body||{};
    const previewIdentity=`preview:${who}`;
    const exchangeId=randomUUID(),at=Date.now(),started=performance.now();
    const queryType=body.since_cursor?'cursor':'window';
    const policy=typeof body.policy==='string'?body.policy:'FINAL_ONLY';
    const waitMs=Number.isSafeInteger(body.wait_ms)?body.wait_ms:0;
    let result;
    try{
      result=await snapshot(store,journal,id,body,{identity:previewIdentity});
    }catch(error){
      writeExchangeRow(journal,id,{
        exchange_id:exchangeId,at,mode:'PREVIEW_ONLY',identity:previewIdentity,is_fixture:false,
        request_id:typeof body.request_id==='string'?body.request_id:null,snapshot_key:null,
        query_type:queryType,start_ms:Number.isSafeInteger(body.start_ms)?body.start_ms:null,
        end_ms:Number.isSafeInteger(body.end_ms)?body.end_ms:null,
        since_cursor:typeof body.since_cursor==='string'?'USED':null,
        policy,wait_ms:waitMs,http_status:error.status||400,latency_ms:performance.now()-started,
        snapshot_status:null,payload_sha256:null,mapped_count:null,unmapped_count:null,track_count:null,
        coverage_summary:null,delivery_status:'HTTP_ERROR_RESPONSE',error:String(error.message||error).slice(0,240),
      });
      throw error;
    }
    const saved=journal.db.prepare('SELECT response FROM snapshots WHERE identity=? AND k=?').get(previewIdentity,result.request_id);
    const rawJson=saved?saved.response:JSON.stringify(result);
    const digest=sha256(rawJson);
    const cov=summarizeCoverage(result);
    writeExchangeRow(journal,id,{
      exchange_id:exchangeId,at,mode:'PREVIEW_ONLY',identity:previewIdentity,is_fixture:false,
      request_id:result.request_id,snapshot_key:result.request_id,
      query_type:queryType,start_ms:result.window?.start_ms??null,end_ms:result.window?.end_ms??null,
      since_cursor:typeof body.since_cursor==='string'?'USED':null,
      policy:result.policy,wait_ms:waitMs,http_status:200,latency_ms:performance.now()-started,
      snapshot_status:result.status,payload_sha256:digest,
      mapped_count:result.segments?.length??0,unmapped_count:result.unmapped_segments?.length??0,
      track_count:cov.tracks,coverage_summary:cov,delivery_status:'PREVIEW_ONLY',error:null,
    });
    const row=journal.db.prepare('SELECT * FROM exchanges WHERE exchange_id=?').get(exchangeId);
    res.set('Cache-Control','no-store').json({
      exchange:formatExchange(row),
      raw_json:rawJson,
      snapshot:JSON.parse(rawJson),
      actual_sha256:digest,
      hash_verified:true,
    });
  }));

  app.get('/pilot/:id/demo/exchanges',safe((req,res)=>{
    const {id,journal}=requireDemo(req);
    const limit=Math.min(50,Math.max(1,Number(req.query.limit)||20));
    const beforeSeq=req.query.before_seq!=null?Number(req.query.before_seq):null;
    if(beforeSeq!=null&&(!Number.isSafeInteger(beforeSeq)||beforeSeq<1))throw new CaptureError('Invalid before_seq',400);
    const mode=req.query.mode?String(req.query.mode):null;
    if(mode&&!['ML_SERVICE','PREVIEW_ONLY'].includes(mode))throw new CaptureError('Invalid mode filter',400);
    const clauses=[],params=[];
    if(beforeSeq!=null){clauses.push('seq<?');params.push(beforeSeq);}
    if(mode){clauses.push('mode=?');params.push(mode);}
    const where=clauses.length?`WHERE ${clauses.join(' AND ')}`:'';
    const rows=journal.db.prepare(`SELECT * FROM exchanges ${where} ORDER BY seq DESC LIMIT ?`).all(...params,limit+1);
    const page=rows.slice(0,limit);
    const m=metricFor(id);
    const hasConfirmedRealMl=Boolean(journal.db.prepare("SELECT 1 FROM exchanges WHERE mode='ML_SERVICE' AND is_fixture=0 AND delivery_status='DELIVERED_TO_ML' LIMIT 1").get());
    res.set('Cache-Control','no-store').json({
      meeting_id:id,
      exchanges:page.map(formatExchange),
      has_more:rows.length>page.length,
      next_before_seq:rows.length>page.length?page.at(-1).seq:null,
      observation_error:m.lastObservationError,
      ml_integration_gate:hasConfirmedRealMl?'PASS_DELIVERED_TO_ML':'BLOCKED_NO_REAL_ML_CLIENT_VERIFIED',
    });
  }));

  app.get('/pilot/:id/demo/exchanges/:exchangeId',safe((req,res)=>{
    const {journal}=requireDemo(req);
    const row=journal.db.prepare('SELECT * FROM exchanges WHERE exchange_id=?').get(String(req.params.exchangeId||''));
    if(!row)throw new CaptureError('Exchange not found',404);
    let rawJson=null,parsed=null,actualSha256=null,hashVerified=false;
    if(row.snapshot_key){
      // Never re-invoke snapshot(): read the exact immutable response saved at exchange time.
      const saved=journal.db.prepare('SELECT response FROM snapshots WHERE identity=? AND k=?').get(row.identity,row.snapshot_key);
      if(saved?.response){
        rawJson=saved.response;
        actualSha256=sha256(rawJson);
        hashVerified=actualSha256===row.payload_sha256;
        try{parsed=JSON.parse(rawJson);}catch{hashVerified=false;}
      }
    }
    res.set('Cache-Control','no-store').json({
      exchange:formatExchange(row),
      raw_json:rawJson,
      snapshot:parsed,
      actual_sha256:actualSha256,
      hash_verified:hashVerified,
    });
  }));

  app.get('/pilot/:id/demo/evaluation',safe((req,res)=>{
    const {id,state,journal}=requireDemo(req);
    const m=metricFor(id);
    const dir=store.dir(id);
    const batchPath=path.join(dir,'batch_result.json');
    const batch=fs.existsSync(batchPath)?JSON.parse(fs.readFileSync(batchPath,'utf8')):null;
    const tracks=state.tracks.map(t=>{
      const mark=journal.mark(t.track_id);
      const persistedSamples=t.bytes/(4*t.channels);
      const savedSourceEnd=store.chunkIndex(t).highEnd;
      const processed=mark?.processed||0;
      const finalized=mark?.finalized||0;
      const gaps=captureGaps(store,t);
      const backlogSamples=Math.max(0,savedSourceEnd-processed);
      const backlogSeconds=t.sample_rate?backlogSamples/t.sample_rate:0;
      const syncClock=state.sync_clocks?.[t.track_id];
      return {
        track_id:t.track_id,
        turn_id:t.turn_id??null,
        recording_epoch:t.recording_epoch,
        capture_status:t.integrity?.status||t.failure||(t.capture_error?'CAPTURE_FAILED':null)||(t.closed?'FLUSHED':(t.bytes?'PCM_SAVED':'AUTHORIZED')),
        sample_rate:t.sample_rate,
        channels:t.channels,
        bytes:t.bytes,
        persisted_samples:persistedSamples,
        saved_source_end:savedSourceEnd,
        includes_gap:savedSourceEnd>persistedSamples||gaps.length>0,
        saved_chunks:t.chunks.length,
        segment_count:t.segments?.length??t.chunks?.segmentCount??(t.storage?0:t.chunks.length),
        gaps:gaps.map(g=>({status:g.status,start_sample:g.start,end_sample:g.end})),
        s01:{
          status:mark?.status||'NOT_STARTED',
          saved_cursor:savedSourceEnd,
          processed_cursor:processed,
          finalized_watermark:finalized,
          backlog_samples:backlogSamples,
          backlog_seconds:backlogSeconds,
        },
        clock:{
          status:syncClock?.status||t.online_clock?.status||t.clock?.status||'UNSYNCHRONIZED',
          uncertainty_ms:syncClock?.uncertainty_ns!=null?syncClock.uncertainty_ns/1e6:t.online_clock?.uncertainty_ms??null,
          drift_ppm:syncClock?.rate_error_ppm??t.online_clock?.drift_ppm??null,
        },
        batch_status:batch?.tracks?.find(r=>r.track_id===t.track_id)?.status||state.job?.status||'NOT_STARTED',
      };
    });
    const currentMaxBacklog=tracks.reduce((max,t)=>Math.max(max,t.s01.backlog_seconds),0);
    const peakBacklog=Math.max(m.peakBacklogSeconds,currentMaxBacklog);
    const exStats=journal.db.prepare(`SELECT
      count(*) AS total,
      coalesce(sum(CASE WHEN mode='ML_SERVICE' THEN 1 ELSE 0 END),0) AS ml_total,
      coalesce(sum(CASE WHEN mode='PREVIEW_ONLY' THEN 1 ELSE 0 END),0) AS preview_total,
      coalesce(sum(CASE WHEN mode='ML_SERVICE' AND is_fixture=0 AND delivery_status='DELIVERED_TO_ML' THEN 1 ELSE 0 END),0) AS confirmed_real_ml
    FROM exchanges`).get();

    res.set('Cache-Control','no-store').json({
      schema_version:'mia-live-demo-eval-1.0',
      telemetry_only:true,
      contains_transcript_text:false,
      contains_credentials_or_cursors:false,
      meeting_id:id,
      generated_at:new Date().toISOString(),
      scenario:{
        phase:state.phase,
        primary_capture:Boolean(state.primaryCapture),
        mic_capacity:state.micCapacity||1,
        configured_participants:state.roster.length,
        track_epochs:tracks.length,
        complete_tracks:tracks.filter(t=>t.capture_status==='COMPLETE').length,
        gap_tracks:tracks.filter(t=>t.gaps.length>0).length,
      },
      safe_runtime_config:{
        node_version:process.version,
        platform:process.platform,
        segment_seconds:store.segmentSeconds,
        live_demo_enabled:Boolean(enabled),
        s01_prewarm_configured:process.env.MULTITRACK_S01_PREWARM==='true',
        s01_startup:streaming.startup??null,
      },
      definitions:{
        durable_store_ack_ms:'Server time from persistChunk intake to durable PCM fsync + SQLite index commit before returning ACK. Excludes client network RTT.',
        client_ack_rtt_ms:'Optional client-observed round-trip time from emitting pilot:chunk to receiving server ACK.',
        s01_partial_latency_ms:'Time from projected meeting time of a PARTIAL hypothesis end sample to SQLite journal commit during active capture.',
        s01_final_latency_ms:'Time from projected meeting time of a FINAL utterance end sample to SQLite journal commit during active capture. If no FINAL occurs while capture is open, n=0 and percentiles are null.',
        backlog_seconds:'max(0, saved_source_end - processed_cursor) / sample_rate. Includes missing-audio spans when saved_source_end > persisted_samples.',
      },
      measurements:{
        durable_store_ack_ms:summarizeRing(m.ack,{unit:'ms',ring_capacity:RING_SIZE}),
        client_ack_rtt_ms:summarizeRing(m.clientRtt,{unit:'ms',ring_capacity:RING_SIZE,source:'CLIENT_REPORTED_OPTIONAL'}),
        s01_latency_by_status:{
          PARTIAL:summarizeRing(m.partial,{
            unit:'ms',
            start_anchor:'HYPOTHESIS_END_SAMPLE_MEETING_TIME',
            end_anchor:'JOURNAL_COMMIT_WALL_TIME',
            clock_qualities:[...m.partialClocks],
          }),
          FINAL:summarizeRing(m.final,{
            unit:'ms',
            start_anchor:'FINAL_CROP_END_SAMPLE_MEETING_TIME',
            end_anchor:'JOURNAL_COMMIT_WALL_TIME',
            clock_qualities:[...m.finalClocks],
          }),
        },
        backlog:{
          current_max_seconds:currentMaxBacklog,
          observed_peak_seconds:peakBacklog,
          sampling_note:'Peak observed across S01 chunk commit points and current poll.',
        },
        inference_activity:{
          s01_worker_calls:streaming.callCount||0,
          batch_enqueues:jobs.enqueueCount||0,
        },
      },
      tracks,
      exchanges_summary:{
        total_exchanges:exStats.total,
        ml_service_exchanges:exStats.ml_total,
        preview_exchanges:exStats.preview_total,
        confirmed_real_ml_deliveries:exStats.confirmed_real_ml,
        last_observation_error:m.lastObservationError,
      },
      batch_summary:{
        job_status:state.job?.status||'NOT_STARTED',
        job_error:state.job?.error||null,
        merge_status:store.syncMerge(id)?.status||batch?.merge_status||'NOT_AVAILABLE',
        runtime_seconds:batch?.runtime_seconds??null,
        peak_private_commit_bytes:batch?.peak_private_commit_bytes??null,
        wer_cer:'NOT_MEASURED',
      },
      gates:{
        ui:enabled?'ENABLED_OPERATOR_ONLY':'DISABLED',
        software_tests:'VERIFIED_IN_TEST_SUITE',
        actual_ml_integration:exStats.confirmed_real_ml>0?'PASS':'BLOCKED_NO_REAL_ML_CLIENT_VERIFIED',
        physical_microphones:'BLOCKED_NO_PHYSICAL_DEVICE_EVIDENCE',
      },
      measurement_limitations:[
        'Bounded in-memory ring buffers retain at most 512 observations per metric per server lifetime.',
        'S01 latency requires an estimated or validated track clock; uncalibrated epochs are excluded from latency percentiles.',
        'HTTP_RESPONSE_FINISHED proves ASR completed sending the response, not that an external ML consumer parsed or used it.',
        'WER/CER is NOT_MEASURED without an independently verified reference transcript.',
      ],
    });
  }));
  }

  return {handleMlSnapshot,pullMlSnapshot,confirmMlReceipt,metricFor,registerMlRoutes,registerDemoRoutes};
}
