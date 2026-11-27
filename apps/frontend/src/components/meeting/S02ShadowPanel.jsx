import {useEffect, useRef, useState} from 'react';

function useTranscriptFeed(origin, meetingId, endpoint, enabled) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer;
    async function refresh() {
      try {
        const response = await fetch(`${origin}/pilot/${meetingId}/${endpoint}`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw Error('Không tải được transcript');
        const data = await response.json();
        if (controller.signal.aborted) return;
        setError('');
        setResult(data);
      } catch (failure) {
        if (controller.signal.aborted) return;
        setError(failure.message);
        setResult(null);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 400);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [enabled, endpoint, origin, meetingId]);
  return { result, error };
}

export function S01Comparison({origin, meetingId}) {
  const [open, setOpen] = useState(false);
  const {result, error} = useTranscriptFeed(origin, meetingId, 'streaming', open);
  const rows = (result?.segments || []).filter(row =>
    row.status === 'FINAL' && row.disposition !== 'RETRACTED' && row.text?.trim()).reverse();
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>S01 · Đối chiếu</summary>
    {open && <section aria-label="S01 đối chiếu">
      {error && <p role="alert">{error}</p>}
      {!error && !rows.length && <p>Đang chờ S01 FINAL.</p>}
      {rows.map(row => <p key={row.segment_id}>{row.text}</p>)}
    </section>}
  </details>;
}

export default function S02ShadowPanel({origin, meetingId, privacyMask, primary = false}) {
  const [open, setOpen] = useState(false);
  const active = primary || open;
  const {result, error} = useTranscriptFeed(origin, meetingId, 's02-shadow', active);
  const rows = (result?.segments || []).filter(row => !primary || row.text?.trim());
  const panel = useRef(null);

  useEffect(() => {
    if (!active || !result || !panel.current) return;
    for (const row of panel.current.querySelectorAll('[data-shadow-segment-id]')) {
      row.dataset.uiVisibleAtMs ||= String(Date.now());
    }
  }, [active, result]);

  const body = <>
        {error && <p role="alert">{error}</p>}
        {primary && !error && !rows.length && <p>Đang chờ S02 FINAL từ mic của bạn.</p>}
        {result && <>
          {!primary && <p>Worker {result.startup?.status ?? 'STARTING'} · ready tracks {result.queue_depth}</p>}
          {!primary && result.progress.map(track => <p key={track.track_id}>
            {track.track_id} · {track.status} · {track.backlog_s.toFixed(2)} s PCM backlog
          </p>)}
          {rows.map(row => <p key={row.segment_id} data-shadow-segment-id={row.segment_id}
            data-crop-ready-at-ms={row.timings?.crop_ready_at_ms}
            data-journal-committed-at-ms={row.journal_committed_at_ms}>
            {primary ? <>{row.text}<br /><small>{row.boundary} · {((row.context_sample_end-row.context_sample_start)/row.source_sample_rate).toFixed(2)} s</small></> :
              <>{row.participant_id} · epoch {row.recording_epoch} · {row.boundary} · {row.max_seconds} s cap
                {' · '}{row.source_sample_start}–{row.source_sample_end} @ {row.source_sample_rate} Hz
                {' · '}{row.clock_status} · {privacyMask ? '[REDACTED — PRIVACY MODE]' : row.text || '[Empty FINAL]'}</>}
          </p>)}
        </>}
  </>;
  if (primary) return <section ref={panel} className="call-sheet-body" aria-label="Transcript S02">{body}</section>;
  return (
    <details ref={panel} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>S02 Live Shadow · Host QA</summary>
      {open && <section aria-label="S02 Live Shadow QA">{body}</section>}
    </details>
  );
}
