import {splitText} from './splitSubtitleText.mjs';
import {useState} from 'react';

const seconds = (sample, rate) => Number.isFinite(sample) && rate > 0 ? `${(sample/rate).toFixed(3)}s` : '—';

export default function PilotSubtitles({track}) {
  const [view,setView]=useState('raw');
  const grouped=view==='grouped' && Array.isArray(track.display_groups);
  return <>
    {Array.isArray(track.display_groups) && <div role="group" aria-label="Transcript view">
      <button aria-pressed={!grouped} onClick={()=>setView('raw')}>Raw Transcript</button>
      <button aria-pressed={grouped} onClick={()=>setView('grouped')}>Grouped Transcript</button>
    </div>}
    {grouped ? track.display_groups.map(group=><section key={group.display_group_id}>
      <p><time>{seconds(group.bounding_start_sample,group.source_sample_rate)} – {seconds(group.bounding_end_sample,group.source_sample_rate)}</time>
        {' · Speaker: '}{group.speaker_attribution_status==='VERIFIED'?group.speaker_id:'UNKNOWN / UNVERIFIED'}</p>
      <div className="whitespace-pre-wrap">{group.display_text}</div>
      <details><summary>Source segments ({group.source_spans.length})</summary>
        {group.source_spans.map((span,index)=><div key={index}>
          <time>{seconds(span.start_sample,group.source_sample_rate)} – {seconds(span.end_sample,group.source_sample_rate)}</time>
          {' · '}{span.source_segment_id}{' · '}{span.speaker_id || 'UNKNOWN / UNVERIFIED'}
          <div className="whitespace-pre-wrap">{span.text}</div>
        </div>)}
      </details>
    </section>) : track.segments.map((row,index) => <section className="pilot-subtitle-group" key={index}
      data-segment-id={row.source_segment_id} data-track-id={row.track_id ?? track.track_id}>
      <p>
        <time>{seconds(row.source_start_sample,row.source_sample_rate)} – {seconds(row.source_end_sample,row.source_sample_rate)}</time>
        {' · '}{row.source_segment_id}{' · Speaker: '}{row.speaker_id || 'UNKNOWN / UNVERIFIED'}
        {row.speaker_id && row.speaker_attribution!=='VERIFIED' ? ' (unverified)' : ''}
      </p>
      {Array.isArray(track.display_groups) ? <div className="whitespace-pre-wrap">{row.text}</div>
        : splitText(row.text).map(line => <div className="whitespace-pre-wrap" key={line.firstWord}>{line.text}</div>)}
    </section>)}
  </>;
}
