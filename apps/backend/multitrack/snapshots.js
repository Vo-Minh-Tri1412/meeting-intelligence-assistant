import {createHash,createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {project} from './timeline.js';

function fail(message,status=400){throw Object.assign(Error(message),{status});}
export function serviceIdentity(req,id,registry){
  const token=(req.headers.authorization||'').match(/^Bearer ([A-Za-z0-9_-]{32,256})$/)?.[1];
  if(!token)fail('Scoped service credential required',401);
  const digest=createHash('sha256').update(token).digest();
  const service=registry.find(s=>s.meetings?.includes(id)&&typeof s.identity==='string'&&
    /^[a-f0-9]{64}$/.test(s.sha256)&&timingSafeEqual(digest,Buffer.from(s.sha256,'hex')));
  if(!service)fail('Service access denied',403);
  return {identity:service.identity,...(service.fixture!=null?{fixture:Boolean(service.fixture)}:{})};
}
function sign(text,secret){return createHmac('sha256',secret).update(text).digest('base64url');}
function pack(data,secret){const body=Buffer.from(JSON.stringify(data)).toString('base64url');return body+'.'+sign(body,secret);}
function unpack(cursor,secret){
  if(typeof cursor!=='string'||cursor.length>2048)fail('Invalid cursor');
  const [body,mac]=cursor.split('.');
  if(!body||cursor.split('.').length!==2||mac!==sign(body,secret))fail('Invalid cursor');
  return JSON.parse(Buffer.from(body,'base64url'));
}
function verifiedTimes(projected) {
  return projected?.clock_status === 'VALIDATED_RELATIVE'
    ? projected
    : {...projected, start_ms: null, end_ms: null};
}
export function captureGaps(store,track){
  if(track.recovery)return track.recovery.gaps;
  if(!track.chunks?.length&&!track.failure&&!track.closed)return [];
  const {highEnd}=store.chunkIndex(track);
  if(highEnd===track.bytes/(4*track.channels)){
    return track.final_sample>highEnd||(track.failure||track.capture_error)&&track.final_sample==null?[{status:'MISSING_AUDIO',start:highEnd,end:track.final_sample??null}]:[];
  }
  const gaps=[];let cursor=0;
  for(const chunk of track.chunks.range?track.chunks.range(0,highEnd):[...track.chunks].sort((a,b)=>a.first_sample-b.first_sample)){
    if(chunk.first_sample>cursor)gaps.push({status:track.closed||track.failure?'MISSING_AUDIO':'PENDING_AUDIO',start:cursor,end:chunk.first_sample});
    cursor=Math.max(cursor,chunk.first_sample+chunk.sample_count);
  }
  if(track.failure||track.capture_error||track.final_sample>cursor)gaps.push({status:'MISSING_AUDIO',start:cursor,end:track.final_sample??null});
  return gaps;
}
export async function snapshot(store,journal,id,query,service){
  const {identity}=service,secret=journal.cursorKey;
  const namespace=journal.namespace??'streaming_s01';
  const shadow=namespace==='live_s02_shadow';
  const policy=query.policy??'FINAL_ONLY';
  if(!['FINAL_ONLY','INCLUDE_PARTIAL'].includes(policy))fail('Invalid revision policy');
  if(shadow&&policy!=='FINAL_ONLY')fail('Shadow supports FINAL_ONLY');
  const since=query.since_cursor?unpack(query.since_cursor,secret):null;
  if(since&&(query.start_ms!=null||query.end_ms!=null))fail('Use either window or cursor');
  const start=since?.page?.start??query.start_ms??0,end=since?.page?.end??query.end_ms??null;
  if(!Number.isSafeInteger(start)||start<0||(end!==null&&(!Number.isSafeInteger(end)||end<=start)))fail('Invalid half-open window');
  if(since&&(since.identity!==identity||since.id!==id||since.policy!==policy||since.namespace!==namespace))fail('Cursor scope mismatch');
  const wait=query.wait_ms??0;
  if(!Number.isSafeInteger(wait)||wait<0||wait>3000)fail('wait_ms must be 0..3000');
  const key=query.request_id??randomUUID(),args=JSON.stringify([id,policy,start,end,wait,query.since_cursor||null]);
  if(key!=null&&(typeof key!=='string'||!/^[-a-zA-Z0-9_]{1,96}$/.test(key)))fail('Invalid request_id');
  function cached(){
    if(key==null)return null;
    const hit=journal.db.prepare('SELECT args,response FROM snapshots WHERE identity=? AND k=?').get(identity,key);
    if(hit&&hit.args!==args)fail('request_id reused with different arguments',409);
    return hit?JSON.parse(hit.response):null;
  }
  const deadline=Date.now()+wait;
  for(;;){
    const prior=cached();if(prior)return prior;
    const state=store.required(id), epoch=Date.parse(state.created_at);
    if(since&&since.sync!==(state.sync_revision||0))fail('Clock revision changed; request a fresh window',409);
    const tracks=new Map(state.tracks.map(t=>[t.track_id,t]));
    const observedEnd=(state.finalized_at?Date.parse(state.finalized_at):Date.now())-epoch;
    const relevant=new Set();
    const coverage=[];
    for(const turn of state.turns||[]){
      if(!turn.approvedAt||(end!==null&&turn.approvedAt-epoch>=end)||(start>0&&turn.endedAt&&turn.endedAt-epoch<=start))continue;
      const sources=state.tracks.filter(t=>t.turn_id===turn.turn_id);
      const targetStart=Math.max(start,turn.approvedAt-epoch), targetEnd=Math.min(end??observedEnd,(turn.endedAt??(epoch+observedEnd))-epoch);
      if(!sources.length)coverage.push({turn_id:turn.turn_id,status:turn.endedAt||turn.capture_start_failed?'MISSING_AUDIO':'PENDING_CAPTURE',start_ms:targetStart,end_ms:targetEnd,covered:false});
      for(const t of sources){
        const mark=journal.mark(t.track_id);
        const saved=t.bytes/(4*t.channels);
        const clock=state.sync_clocks?.[t.track_id];
        relevant.add(t.track_id);
        const ranges=(clock?.regions||(clock?[clock]:[])).flatMap(c=>{
          const left=c.valid_source_start_sample,right=Math.min(mark?.finalized??0,c.valid_source_end_sample);
          return right>=left?[project(state,t,left,right)]:[];
        }).filter(x=>x.clock_status==='VALIDATED_RELATIVE').sort((a,b)=>a.start_ms-b.start_ms);
        let frontier=targetStart;
        for(const range of ranges){if(range.start_ms+range.uncertainty_ms>frontier)break;frontier=Math.max(frontier,range.end_ms-range.uncertainty_ms);}
        const mapped=ranges.at(-1)||project(state,t,mark?.finalized??0,mark?.finalized??0);
        const covered=store.chunkIndex(t).highEnd===saved&&t.integrity?.status!=='INCOMPLETE'&&!t.failure&&!t.capture_error&&!mark?.status?.startsWith('BLOCKED')&&
          (!shadow||['RUNNING','FINALIZED'].includes(mark?.status))&&ranges.length>0&&frontier>=targetEnd;
        const gaps=captureGaps(store,t).map(g=>({...g,source_sample_start:g.start,source_sample_end:g.end,...verifiedTimes(g.end!=null?project(state,t,g.start,g.end):null)}));
        const processedEnd=mark?.processed||0;
        const missingBeforeEnd=gaps.reduce((n,g)=>n+Math.max(0,Math.min(processedEnd,g.end??processedEnd)-g.start),0);
        coverage.push({turn_id:turn.turn_id,track_id:t.track_id,recording_epoch:t.recording_epoch,
          saved_source_end:store.chunkIndex(t).highEnd,processed_source_end:processedEnd,
          status:t.failure||t.capture_error?'MISSING_AUDIO':mark?.status||'PENDING',received_end_sample:t.received_end??null,persisted_samples:saved,
          vad_processed_samples:processedEnd-missingBeforeEnd,
          [shadow?'s02_shadow_accounted_samples':'s01_accounted_samples']:processedEnd-missingBeforeEnd,
          finalized_samples:mark?.finalized||0,processing_watermark:verifiedTimes(mapped).end_ms,clock_status:mapped.clock_status,
          start_ms:targetStart,end_ms:targetEnd,validated_ranges:ranges,gaps,covered});
      }
    }
    const complete=coverage.every(c=>c.covered)&&(end===null||observedEnd>=end);
    if(!complete&&Date.now()<deadline){await delay(50);continue;}
    const head=since?.page?.through??journal.db.prepare('SELECT coalesce(max(id),0) AS head FROM events').get().head;
    const rows=journal.db.prepare(`SELECT id,row FROM events WHERE id>? AND id<=? AND (?='INCLUDE_PARTIAL' OR status='FINAL')
       AND id IN (SELECT max(id) FROM events WHERE id<=? GROUP BY segment) ORDER BY id LIMIT 1001`).all(since?.head||0,head,policy,head);
    const page=rows.slice(0,1000),segments=[],unmapped=[];
    for(const event of page){
      const row=JSON.parse(event.row), times=project(state,tracks.get(row.track_id),row.source_sample_start,row.source_sample_end);
      const value={...row,track_owner_participant_id:row.participant_id,speaker_attribution:row.speaker_attribution||'UNVERIFIED_TRACK_OWNER_ONLY',meeting_id:id,...verifiedTimes(times)};
      if(row.disposition==='RETRACTED'&&since){segments.push({...value,intersects_window:null});continue;}
      if(row.disposition==='RETRACTED')continue;
      if(times.clock_status!=='VALIDATED_RELATIVE'){if(relevant.has(row.track_id))unmapped.push({...value,window_membership:'UNKNOWN'});}
      else if(times.end_ms>start&&(end===null||times.start_ms<end))segments.push({...value,intersects_window:true,crosses_window_boundary:times.start_ms<start||(end!==null&&times.end_ms>end)});
    }
    segments.sort((a,b)=>a.start_ms-b.start_ms||a.track_id.localeCompare(b.track_id)||a.segment_id.localeCompare(b.segment_id));
    journal.db.prepare('INSERT INTO access_log VALUES(?,?,?)').run(Date.now(),identity,since?'cursor':'window');
    const more=rows.length>page.length;
    const result={request_id:key,window:{start_ms:start,end_ms:end},overlap_policy:'PRESERVE_INDEPENDENT_UTTERANCES',meeting_id:id,namespace,policy,status:complete&&!more&&!unmapped.length?'COMPLETE':'PARTIAL',
      coverage,segments,unmapped_segments:unmapped,has_more:more,
      next_cursor:pack({id,identity,policy,page:more?{start,end,through:head}:null,namespace,sync:state.sync_revision||0,head:more?page.at(-1).id:head},secret)};
    if(key!=null){
      const existing=cached();if(existing)return existing;
      journal.db.prepare('INSERT INTO snapshots VALUES(?,?,?,?)').run(identity,key,args,JSON.stringify(result));
    }
    return result;
  }
}
