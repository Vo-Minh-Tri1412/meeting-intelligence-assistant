import {useEffect, useRef, useState} from 'react';

export default function S02ShadowPanel({origin, meetingId, privacyMask}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const panel = useRef(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let timer;
    async function refresh() {
      try {
        const response = await fetch(`${origin}/pilot/${meetingId}/s02-shadow`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw Error('Shadow transcript unavailable');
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
  }, [open, origin, meetingId]);

  useEffect(() => {
    if (!open || !result) return;
    for (const row of panel.current.querySelectorAll('[data-shadow-segment-id]')) {
      row.dataset.uiVisibleAtMs ||= String(Date.now());
    }
  }, [open, result]);

  return (
    <details ref={panel} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>S02 Live Shadow · Host QA</summary>
      {open && <section aria-label="S02 Live Shadow QA">
        {error && <p role="alert">{error}</p>}
        <p>Shadow results for comparison. See Streaming S01 above for the meeting transcript.</p>
        {result && <>
          <p>Worker {result.startup?.status ?? 'STARTING'} · ready tracks {result.queue_depth}</p>
          {result.progress.map(track => <p key={track.track_id}>
            {track.track_id} · {track.status} · {track.backlog_s.toFixed(2)} s PCM backlog
          </p>)}
          {result.segments.map(row => <p key={row.segment_id} data-shadow-segment-id={row.segment_id}
            data-crop-ready-at-ms={row.timings?.crop_ready_at_ms}
            data-journal-committed-at-ms={row.journal_committed_at_ms}>
            {row.participant_id} · epoch {row.recording_epoch} · {row.boundary} · {row.max_seconds} s cap
            {' · '}{row.source_sample_start}–{row.source_sample_end} @ {row.source_sample_rate} Hz
            {' · '}{row.clock_status} · {privacyMask ? '[REDACTED — PRIVACY MODE]' : row.text || '[Empty FINAL]'}
          </p>)}
        </>}
      </section>}
    </details>
  );
}
