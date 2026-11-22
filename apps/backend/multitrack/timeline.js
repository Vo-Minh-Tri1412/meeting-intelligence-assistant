// Coordinates are milliseconds since this meeting's capture registry was created.
export function clockFit(points, rate) {
  if (points.length < 2) return null;
  const first=points[0], last=points.at(-1);
  if(last.sample<=first.sample || last.ms<=first.ms) throw Error('Contradictory clock anchors');
  for(let i=1;i<points.length;i++)if(points[i].sample<=points[i-1].sample||points[i].ms<=points[i-1].ms)throw Error('Nonmonotonic calibration');
  const slope=(last.ms-first.ms)/(last.sample-first.sample);
  const uncertainty=Math.max(...points.map(p=>p.error+Math.abs(first.ms+(p.sample-first.sample)*slope-p.ms)));
  return {status:'ESTIMATED', sample:first.sample, ms:first.ms, ms_per_sample:slope,
    drift_ppm:(1000/rate/slope-1)*1e6, uncertainty_ms:uncertainty, end_sample:last.sample};
}

export function project(state,track,start,end) {
  const current=state.sync_clocks?.[track.track_id];
  const validated=current?.regions?.findLast(c=>start>=c.valid_source_start_sample&&end<=c.valid_source_end_sample)||current;
  if(validated?.coordinate==='SERVER_RELATIVE'&&start>=validated.valid_source_start_sample&&end<=validated.valid_source_end_sample){
    const p=validated.projection;
    const map=n=>(p.anchor_meeting_ns+(n-p.anchor_source_sample)*p.meeting_ns_per_source_sample_numerator/p.meeting_ns_per_source_sample_denominator)/1e6;
    return {start_ms:map(start),end_ms:map(end),clock_status:'VALIDATED_RELATIVE',clock_revision:validated.revision??state.sync_revision,uncertainty_ms:validated.uncertainty_ns/1e6};
  }
  const reference=state.tracks.find(t=>t.track_id===validated?.reference_track_id);
  const anchor=reference?.online_clock;
  if(!validated?.coordinate && validated?.status==='VALIDATED' && anchor && start>=validated.valid_source_start_sample && end<=validated.valid_source_end_sample){
    const p=validated.projection;
    const map=n=>{
      const ns=p.anchor_meeting_ns+(n-p.anchor_source_sample)*p.meeting_ns_per_source_sample_numerator/p.meeting_ns_per_source_sample_denominator;
      return ns*reference.sample_rate/1e9;
    };
    if(map(start)>=anchor.sample && map(end)<=anchor.end_sample)
      return {start_ms:anchor.ms+(map(start)-anchor.sample)*anchor.ms_per_sample,
        end_ms:anchor.ms+(map(end)-anchor.sample)*anchor.ms_per_sample,clock_status:'VALIDATED_RELATIVE',uncertainty_ms:anchor.uncertainty_ms+validated.uncertainty_ns/1e6};
  }
  const c=track.online_clock;
  if(c && start>=c.sample && end<=c.end_sample) return {start_ms:c.ms+(start-c.sample)*c.ms_per_sample,
    end_ms:c.ms+(end-c.sample)*c.ms_per_sample,clock_status:'ESTIMATED',uncertainty_ms:c.uncertainty_ms};
  return {start_ms:null,end_ms:null,clock_status:'UNVALIDATED',uncertainty_ms:null};
}
