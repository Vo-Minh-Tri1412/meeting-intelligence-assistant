import fs from 'node:fs';
import path from 'node:path';
const integer=x=>Number.isSafeInteger(x)&&x>=0;
// Fit source->reference audible events; no packet receipt/capture-wall-clock assumptions.
export function validateEvidence(source,reference,e){
  if(!source.audio||!reference.audio)throw Error('Complete original audio required for source and reference epochs');
  if(e.method!=='SHARED_AUDIBLE_EVENTS'||e.operator_verified_audio!==true||!e.notes?.trim()||e.source_audio_sha256!==source.audio?.sha256||e.reference_audio_sha256!==reference.audio?.sha256)throw Error('Original audio hashes and explicit audible-event verification required');
  if(!Array.isArray(e.events)||e.events.length<5||e.events.length>32||!Number.isFinite(e.maximum_error_ms)||e.maximum_error_ms<=0||e.maximum_error_ms>50)throw Error('Need two endpoint events and at least three held-out events; declared error budget<=50ms');
  const rows=e.events.slice().sort((a,b)=>a.source_sample-b.source_sample),seen=new Set();
  for(const [i,r]of rows.entries()){
    if(typeof r.event_id!=='string'||!r.event_id||seen.has(r.event_id))throw Error('Unique audible event IDs required');seen.add(r.event_id);
    for(const k of ['source_sample','reference_sample','source_uncertainty_samples','reference_uncertainty_samples'])if(!integer(r[k]))throw Error('Event coordinates/uncertainties must be nonnegative integers');
    if(r.source_sample<(source.audio.first_sample||0)||r.reference_sample<(reference.audio.first_sample||0)||r.source_sample>source.audio.sample_count||r.reference_sample>reference.audio.sample_count||i&&(r.source_sample<=rows[i-1].source_sample||r.reference_sample<=rows[i-1].reference_sample))throw Error('Invalid event order/range or epoch pairing');
  }
  const a=rows[0],b=rows.at(-1),delta=b.source_sample-a.source_sample,numerator=(b.reference_sample-a.reference_sample)*1e9,denominator=delta*reference.sample_rate;
  const slope=numerator/denominator,offset=a.reference_sample*1e9/reference.sample_rate-a.source_sample*slope;
  const propagation=r=>r.source_uncertainty_samples*slope+r.reference_uncertainty_samples*1e9/reference.sample_rate;
  const holdouts=rows.slice(1,-1).map(r=>({event_id:r.event_id,residual_ns:Math.round(offset+r.source_sample*slope-r.reference_sample*1e9/reference.sample_rate),annotation_uncertainty_ns:Math.ceil(propagation(r))}));
  const bound=Math.ceil(Math.max(...holdouts.map(r=>Math.abs(r.residual_ns)+r.annotation_uncertainty_ns))+Math.max(propagation(a),propagation(b)));
  if(bound>e.maximum_error_ms*1e6)throw Error('Held-out error plus declared annotation uncertainty exceeds budget');
  // Reduced integer ratio prevents unsafe multiplication in exported projection.
  const gcd=(x,y)=>y?gcd(y,x%y):x;const g=gcd(BigInt(b.reference_sample-a.reference_sample)*1000000000n,BigInt(delta)*BigInt(reference.sample_rate));
  return {status:'VALIDATED',authority:'OPERATOR_VERIFIED_AUDIBLE_EVENTS_NOT_AUTOMATIC_PHYSICAL_PROOF',reference_track_id:reference.track_id,offset_ns:offset,rate_error_ppm:(1e9/source.sample_rate/slope-1)*1e6,uncertainty_ns:bound,valid_source_start_sample:a.source_sample,valid_source_end_sample:b.source_sample,heldout_events:holdouts,
    validation_evidence:e,projection:{anchor_source_sample:a.source_sample,anchor_meeting_ns:Math.round(a.reference_sample*1e9/reference.sample_rate),meeting_ns_per_source_sample_numerator:Number(BigInt(b.reference_sample-a.reference_sample)*1000000000n/g),meeting_ns_per_source_sample_denominator:Number(BigInt(delta)*BigInt(reference.sample_rate)/g)}};
}
export function ingestEvidence(store,id,operator,request,windows=null){
  const s=store.owner(id,operator);if(!(s.phase==='OPEN'&&windows)&&s.phase!=='FINALIZED'||['RUNNING','QUEUED'].includes(s.job.status)||store.exportLocks.has(id))throw Error('Wait for terminal batch/export before synchronization revision');
  if(!s.primaryCapture&&s.sync_reference_track_id&&s.sync_reference_track_id!==request.reference_track_id)throw Error('All epochs must use the same immutable reference track clock');
  const [,source]=store.track(id,request.track_id),[,reference]=store.track(id,request.reference_track_id);
  const evidenceTrack=(t,w)=>w?{...t,audio:{sha256:w.sha256,first_sample:w.start,sample_count:w.end}}:t;
  const clock=validateEvidence(evidenceTrack(source,windows?.source),evidenceTrack(reference,windows?.reference),request);
  if(source.turn_id){
    // Convert reference-relative nanoseconds once, here, for both native namespaces.
    const c=reference.online_clock,p=clock.projection;
    if(!c)throw Error('Reference epoch has no server calibration');
    const referenceSamples=n=>(p.anchor_meeting_ns+(n-p.anchor_source_sample)*p.meeting_ns_per_source_sample_numerator/p.meeting_ns_per_source_sample_denominator)*reference.sample_rate/1e9;
    const at=referenceSamples(p.anchor_source_sample);
    const refStep=referenceSamples(p.anchor_source_sample+1)-at;
    clock.valid_source_start_sample=Math.max(clock.valid_source_start_sample,Math.ceil(p.anchor_source_sample+(c.sample-at)/refStep));
    clock.valid_source_end_sample=Math.min(clock.valid_source_end_sample,Math.floor(p.anchor_source_sample+(c.end_sample-at)/refStep));
    if(clock.valid_source_end_sample<=clock.valid_source_start_sample)throw Error('No calibrated interval shared with reference');
    p.anchor_meeting_ns=Math.round(1e6*(c.ms+(at-c.sample)*c.ms_per_sample));
    p.meeting_ns_per_source_sample_numerator=Math.round(refStep*c.ms_per_sample*1e12);
    p.meeting_ns_per_source_sample_denominator=1e6;
    clock.uncertainty_ns+=Math.ceil(c.uncertainty_ms*1e6);
    if(clock.uncertainty_ns>request.maximum_error_ms*1e6)throw Error('Combined server calibration and annotation uncertainty exceeds the declared budget');
    clock.coordinate='SERVER_RELATIVE';
  }
  const revision=(s.sync_revision||0)+1,folder=path.join(store.dir(id),'synchronization');fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const previous=s.sync_clocks?.[source.track_id];
  const regions=previous?.regions?.slice()||(previous?[{...previous}]:[]);
  for(const prior of regions){
    if(clock.coordinate!=='SERVER_RELATIVE'||prior.coordinate!==clock.coordinate)continue;
    const left=Math.max(prior.valid_source_start_sample,clock.valid_source_start_sample),right=Math.min(prior.valid_source_end_sample,clock.valid_source_end_sample);
    const at=(c,n)=>{const p=c.projection;return p.anchor_meeting_ns+(n-p.anchor_source_sample)*p.meeting_ns_per_source_sample_numerator/p.meeting_ns_per_source_sample_denominator;};
    if(left<=right&&[left,right].some(n=>Math.abs(at(clock,n)-at(prior,n))>clock.uncertainty_ns+prior.uncertainty_ns))throw Error('Clock revision contradicts a validated interval');
  }
  regions.push({...clock,revision});
  const record={meeting_id:id,revision,operator,saved_at:new Date().toISOString(),track_id:source.track_id,reference_track_id:reference.track_id,clock};
  fs.writeFileSync(path.join(folder,`revision-${revision}.json`),JSON.stringify(record,null,2),{flag:'wx',mode:0o600});s.sync_reference_track_id??=reference.track_id;s.sync_revision=revision;s.sync_clocks={...s.sync_clocks,[source.track_id]:{...clock,regions}};store.save(s);return record;
}
