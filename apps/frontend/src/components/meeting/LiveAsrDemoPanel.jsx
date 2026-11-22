import {useState} from 'react';
import PilotSubtitles from './PilotSubtitles.jsx';
import {computeTrackCursorProgress,formatReadableTranscript,maskProtectedText} from './liveAsrDemoState.mjs';

function downloadBlob(filename,text){
  const blob=new Blob([text],{type:'application/json'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;
  a.download=filename;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export default function LiveAsrDemoPanel({
  origin,
  meetingId,
  status,
  live,
  liveSegments,
  liveTotal,
  liveHasMore,
  onLoadOlderLive,
  transcripts,
  privacyMask,
  onTogglePrivacy,
  demoExchanges,
  exchangesMeta,
  onRefreshExchanges,
  onLoadOlderExchanges,
  selectedExchange,
  onSelectExchange,
  onRequestPreview,
  evaluation,
  onLoadEvaluation,
}){
  const [queryMode,setQueryMode]=useState('window');
  const [startMs,setStartMs]=useState('0');
  const [endMs,setEndMs]=useState('30000');
  const [sinceCursor,setSinceCursor]=useState('');
  const [policy,setPolicy]=useState('FINAL_ONLY');
  const [requestId,setRequestId]=useState('');
  const [copyMessage,setCopyMessage]=useState('');

  const mask=text=>maskProtectedText(text,privacyMask);
  const progressByTrack=new Map((live?.progress||[]).map(p=>[p.track,p]));

  const submitPreview=async(overrideBody=null)=>{
    const body=overrideBody||(queryMode==='cursor'
      ?{since_cursor:sinceCursor.trim(),policy,...(requestId.trim()?{request_id:requestId.trim()}:{})}
      :{start_ms:Number(startMs),end_ms:endMs.trim()===''?null:Number(endMs),policy,...(requestId.trim()?{request_id:requestId.trim()}:{})});
    const detail=await onRequestPreview(body);
    if(detail?.snapshot?.next_cursor){
      setSinceCursor(detail.snapshot.next_cursor);
    }
  };

  const fetchNextCursor=async()=>{
    const nextCursor=selectedExchange?.snapshot?.next_cursor;
    const activePolicy=selectedExchange?.exchange?.policy||policy;
    if(!nextCursor)return;
    setPolicy(activePolicy);
    setQueryMode('cursor');
    setSinceCursor(nextCursor);
    await submitPreview({since_cursor:nextCursor,policy:activePolicy});
  };

  const copyText=async(label,text)=>{
    if(privacyMask)return;
    try{
      await navigator.clipboard.writeText(text);
      setCopyMessage(label);
    }catch{
      setCopyMessage('Clipboard unavailable');
    }
  };

  return (
    <div data-testid="live-asr-demo-root">
      <section aria-label="Privacy and Demo Controls">
        <div style={{display:'flex',flexWrap:'wrap',alignItems:'center',justifyContent:'space-between',gap:8}}>
          <h3>Live ASR Monitor &amp; ML Transcript Inspector</h3>
          <button type="button" data-testid="privacy-toggle-btn" onClick={onTogglePrivacy}>
            {privacyMask?'Privacy mask: ON (Protected text hidden)':'Privacy mask: OFF (Showing transcript text)'}
          </button>
        </div>
        {copyMessage&&<p aria-live="polite">{copyMessage}</p>}
      </section>

      <section aria-label="Per-track Capture and S01 Cursor Progress">
        <h3>Capture &amp; S01 Progress by Track / Epoch</h3>
        {(status?.tracks||[]).length===0?<p>No recording tracks started yet.</p>:(
          <ul>
            {(status?.tracks||[]).map(t=>{
              const p=progressByTrack.get(t.track_id);
              const {persistedSamples:persisted,savedSourceEnd:savedEnd,processedCursor:processed,finalizedWatermark:finalized,includesGap:hasGap,backlogSamples,backlogSeconds}=computeTrackCursorProgress(t,p);
              const gaps=t.gaps||[];
              const backlogSec=backlogSeconds.toFixed(2);
              return (
                <li key={t.track_id} data-testid={`track-progress-${t.track_id}`} style={{marginBottom:8}}>
                  <strong>{t.participant_id}</strong> · epoch {t.recording_epoch} · turn {t.turn_id||'legacy'} · capture <strong>{t.status}</strong> · {t.sample_rate} Hz ({t.channels||1} ch)
                  <div>
                    Persisted samples: <strong>{persisted}</strong> ({t.bytes??0} bytes, {t.saved_chunks} chunks, {t.segment_count??0} segments) ·
                    Saved cursor (highEnd): <strong>{savedEnd}</strong> ·
                    Processed cursor: <strong>{processed}</strong> ·
                    Finalized watermark: <strong>{finalized}</strong> ·
                    S01 status: <strong>{p?.status||'PENDING'}</strong>
                  </div>
                  <div>
                    Backlog: <strong>{backlogSec} s</strong> ({backlogSamples} samples){hasGap?' — includes missing-audio gap (saved_source_end > persisted_samples)':''} ·
                    Clock: <strong>{t.sync_status}</strong>{t.clock_uncertainty_ms!=null?` (±${Number(t.clock_uncertainty_ms).toFixed(1)} ms)`:''}
                  </div>
                  {gaps.length>0&&(
                    <div role="note">
                      Gaps: {gaps.map((g,idx)=>`[${g.start}..${g.end??'EOF'}) (${g.status})`).join(', ')}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Live S01 Transcript Stream">
        <h3>Live S01 Transcript ({liveSegments.length} displayed / {liveTotal} total segments in journal)</h3>
        <p>Keyed by track_id + segment_id. Open PARTIAL hypotheses are marked FINAL PENDING until journal emits FINAL.</p>
        {liveSegments.length===0?<p>No S01 segments emitted yet.</p>:(
          <ul>
            {liveSegments.map(r=>(
              <li key={`${r.track_id}::${r.segment_id}`} data-testid={`s01-seg-${r.segment_id}`}>
                <strong>{r.participant_id}</strong> · track {r.track_id.slice(0,8)} · seg <code>{r.segment_id}</code> · r{r.revision} ·{' '}
                <strong>{r.disposition==='RETRACTED'?'RETRACTED':r.status==='FINAL'?'FINAL':'PARTIAL (FINAL PENDING)'}</strong> ·{' '}
                samples [{r.source_sample_start}..{r.source_sample_end}) @ {r.source_sample_rate} Hz ·{' '}
                clock {r.clock_status}{r.start_ms!=null?` [${Number(r.start_ms).toFixed(0)}..${Number(r.end_ms).toFixed(0)} ms)`:''}:{' '}
                <span data-testid="s01-seg-text">{mask(r.text)}</span>
              </li>
            ))}
          </ul>
        )}
        {liveHasMore&&(
          <button type="button" onClick={onLoadOlderLive}>Load older S01 segments</button>
        )}
      </section>

      {status?.demo_enabled&&(
        <section aria-label="ML Transcript Inspector" data-testid="ml-transcript-inspector">
          <h3>ML Transcript Inspector (ASR–ML Boundary)</h3>
          <p>
            ML Integration Gate: <strong>{exchangesMeta?.ml_integration_gate||'BLOCKED_NO_REAL_ML_CLIENT_VERIFIED'}</strong>
            {' · '}Operator requests run in isolated <strong>PREVIEW_ONLY</strong> mode.
          </p>
          {exchangesMeta?.observation_error&&(
            <p role="alert">Exchange observer warning: {exchangesMeta.observation_error.message}</p>
          )}

          <div style={{padding:12,border:'1px solid #cbd5e1',borderRadius:6,marginBottom:12}}>
            <h4>Mode A — Request ML Transcript (Operator Preview)</h4>
            <div style={{display:'flex',flexWrap:'wrap',gap:12,alignItems:'center'}}>
              <label>
                Query mode:{' '}
                <select value={queryMode} onChange={e=>setQueryMode(e.target.value)} data-testid="preview-query-mode">
                  <option value="window">Window [start_ms, end_ms)</option>
                  <option value="cursor">Cursor (since_cursor)</option>
                </select>
              </label>
              <label>
                Policy:{' '}
                <select value={policy} onChange={e=>setPolicy(e.target.value)} data-testid="preview-policy">
                  <option value="FINAL_ONLY">FINAL_ONLY</option>
                  <option value="INCLUDE_PARTIAL">INCLUDE_PARTIAL</option>
                </select>
              </label>
              {queryMode==='window'?(
                <>
                  <label>
                    start_ms:{' '}
                    <input type="number" min="0" step="100" value={startMs} onChange={e=>setStartMs(e.target.value)} data-testid="preview-start-ms"/>
                  </label>
                  <label>
                    end_ms:{' '}
                    <input type="number" min="1" step="100" value={endMs} onChange={e=>setEndMs(e.target.value)} data-testid="preview-end-ms"/>
                  </label>
                </>
              ):(
                <label>
                  since_cursor:{' '}
                  <input type="text" value={sinceCursor} onChange={e=>setSinceCursor(e.target.value)} placeholder="Signed next_cursor" data-testid="preview-since-cursor"/>
                </label>
              )}
              <label>
                request_id (optional):{' '}
                <input type="text" value={requestId} onChange={e=>setRequestId(e.target.value)} placeholder="auto UUID" data-testid="preview-request-id"/>
              </label>
            </div>
            <div>
              <button type="button" data-testid="request-ml-preview-btn" onClick={()=>void submitPreview()}>
                Request ML Transcript (Preview)
              </button>
              <button
                type="button"
                data-testid="fetch-next-cursor-btn"
                disabled={!selectedExchange?.snapshot?.next_cursor}
                onClick={()=>void fetchNextCursor()}
              >
                Fetch next (next_cursor)
              </button>
              <button type="button" data-testid="refresh-exchanges-btn" onClick={onRefreshExchanges}>
                Refresh exchange history
              </button>
            </div>
          </div>

          <div>
            <h4>Mode B &amp; A — Immutable Exchange History ({demoExchanges.length} loaded)</h4>
            {demoExchanges.length===0?<p>No ML or Preview snapshot exchanges recorded yet.</p>:(
              <ul>
                {demoExchanges.map(ex=>(
                  <li key={ex.exchange_id} data-testid={`exchange-row-${ex.exchange_id}`} style={{marginBottom:6}}>
                    <code>{ex.exchange_id.slice(0,8)}</code> · <strong>{ex.mode}</strong> ·{' '}
                    <span>{ex.identity}</span> ({ex.client_label}) · req <code>{ex.request_id||'none'}</code> ·{' '}
                    {ex.query_type==='window'?`[${ex.window?.start_ms}..${ex.window?.end_ms??'∞'}) ms`:'since_cursor'} ·{' '}
                    policy <strong>{ex.policy}</strong> · HTTP {ex.http_status} ({Number(ex.latency_ms||0).toFixed(1)} ms) ·{' '}
                    delivery <strong>{ex.delivery_status}</strong> ·{' '}
                    sha256 <code>{ex.payload_sha256?ex.payload_sha256.slice(0,12):'n/a'}</code>{' '}
                    <button type="button" data-testid={`inspect-exchange-${ex.exchange_id}`} onClick={()=>onSelectExchange(ex.exchange_id)}>
                      Inspect snapshot
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {exchangesMeta?.has_more&&(
              <button type="button" onClick={onLoadOlderExchanges}>Load older exchanges</button>
            )}
          </div>

          {selectedExchange&&(
            <div data-testid="selected-exchange-detail" style={{marginTop:16,padding:12,border:'2px solid #075fae',borderRadius:6}}>
              <h4>Selected Snapshot Exchange Verification</h4>
              <p>
                Exchange ID: <code data-testid="detail-exchange-id">{selectedExchange.exchange?.exchange_id}</code> ·
                Request ID: <code data-testid="detail-request-id">{selectedExchange.exchange?.request_id}</code> ·
                Mode: <strong data-testid="detail-mode">{selectedExchange.exchange?.mode}</strong> ·
                Client: <strong>{selectedExchange.exchange?.client_label}</strong> ·
                Delivery: <strong data-testid="detail-delivery-status">{selectedExchange.exchange?.delivery_status}</strong>
              </p>
              <p>
                Recorded SHA-256: <code data-testid="detail-recorded-sha256">{selectedExchange.exchange?.payload_sha256||'none'}</code> ·
                Actual SQLite SHA-256: <code data-testid="detail-actual-sha256">{selectedExchange.actual_sha256||'none'}</code> ·
                Integrity: <strong data-testid="detail-hash-verified">{selectedExchange.hash_verified?'VERIFIED_SHA256_MATCH':'HASH_MISMATCH_OR_UNAVAILABLE'}</strong>
              </p>
              <p>
                Policy: <strong>{selectedExchange.exchange?.policy}</strong> ·
                Snapshot Status: <strong>{selectedExchange.snapshot?.status||selectedExchange.exchange?.snapshot_status}</strong> ·
                Tracks in coverage: <strong>{selectedExchange.snapshot?.coverage?.length??0}</strong> ·
                Mapped segments: <strong>{selectedExchange.snapshot?.segments?.length??0}</strong> ·
                Unmapped segments: <strong>{selectedExchange.snapshot?.unmapped_segments?.length??0}</strong>
              </p>

              <h5>1. Merged Transcript (Mapped Segments: {selectedExchange.snapshot?.segments?.length??0})</h5>
              {(selectedExchange.snapshot?.segments||[]).length===0?(
                <p>No mapped segments in this window/cursor (may be waiting for FINAL or validated clock).</p>
              ):(
                <ul>
                  {selectedExchange.snapshot.segments.map(seg=>(
                    <li key={`${seg.segment_id}:${seg.revision}`} data-testid={`inspector-mapped-${seg.segment_id}`}>
                      [{Number(seg.start_ms).toFixed(1)}..{Number(seg.end_ms).toFixed(1)} ms ±{Number(seg.uncertainty_ms||0).toFixed(1)} ms] ·
                      track <code>{seg.track_id}</code> · turn <code>{seg.turn_id||'n/a'}</code> ·
                      seg <code>{seg.segment_id}</code> r{seg.revision} <strong>{seg.status}</strong> ({seg.clock_status}):{' '}
                      <span data-testid="inspector-mapped-text">{mask(seg.text)}</span>
                    </li>
                  ))}
                </ul>
              )}

              <h5>2. Unmapped / Pending Segments &amp; Coverage Watermarks</h5>
              {(selectedExchange.snapshot?.unmapped_segments||[]).length===0?(
                <p>No unmapped segments.</p>
              ):(
                <ul>
                  {selectedExchange.snapshot.unmapped_segments.map(seg=>(
                    <li key={`unmapped:${seg.segment_id}:${seg.revision}`} data-testid={`inspector-unmapped-${seg.segment_id}`}>
                      samples [{seg.source_sample_start}..{seg.source_sample_end}) @ {seg.source_sample_rate} Hz ·
                      track <code>{seg.track_id}</code> · seg <code>{seg.segment_id}</code> r{seg.revision} <strong>{seg.status}</strong> ·
                      clock <strong>{seg.clock_status}</strong> (membership: {seg.window_membership}):{' '}
                      <span data-testid="inspector-unmapped-text">{mask(seg.text)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <h6>Track Coverage &amp; Watermarks ({selectedExchange.snapshot?.coverage?.length??0})</h6>
              <ul>
                {(selectedExchange.snapshot?.coverage||[]).map((c,idx)=>(
                  <li key={c.track_id||c.turn_id||idx}>
                    turn <code>{c.turn_id}</code> · track <code>{c.track_id||'no-track'}</code> · status <strong>{c.status}</strong> ·
                    covered: <strong>{String(Boolean(c.covered))}</strong> ·
                    persisted: {c.persisted_samples??0} · saved_end: {c.saved_source_end??0} ·
                    processed_end: {c.processed_source_end??0} · finalized: {c.finalized_samples??0} ·
                    watermark: {c.processing_watermark!=null?`${Number(c.processing_watermark).toFixed(1)} ms`:'null'} ({c.clock_status||'n/a'}) ·
                    gaps: {(c.gaps||[]).length}
                  </li>
                ))}
              </ul>

              <h5>3. Exact ML Payload (Immutable Raw JSON)</h5>
              <div>
                <button
                  type="button"
                  data-testid="copy-raw-json-btn"
                  disabled={privacyMask||!selectedExchange.raw_json}
                  onClick={()=>void copyText('Copied exact ML Raw JSON',selectedExchange.raw_json)}
                >
                  Copy JSON (Exact bytes)
                </button>
                <button
                  type="button"
                  data-testid="download-raw-json-btn"
                  disabled={privacyMask||!selectedExchange.raw_json}
                  onClick={()=>downloadBlob(`ml-snapshot-${selectedExchange.exchange?.exchange_id}.json`,selectedExchange.raw_json)}
                >
                  Download JSON (Exact bytes)
                </button>
                <button
                  type="button"
                  data-testid="copy-readable-transcript-btn"
                  disabled={privacyMask||!selectedExchange.snapshot}
                  onClick={()=>void copyText('Copied readable transcript presentation',formatReadableTranscript(selectedExchange.snapshot))}
                >
                  Copy Transcript (Readable presentation)
                </button>
              </div>
              <pre data-testid="inspector-raw-json" style={{maxHeight:240,overflow:'auto',padding:8,background:'#f1f5f9',border:'1px solid #cbd5e1'}}>
                {privacyMask?'[REDACTED — PRIVACY MODE]':(selectedExchange.raw_json||'No raw JSON payload')}
              </pre>
            </div>
          )}
        </section>
      )}

      {status?.export_available&&(
        <section aria-label="Post-Meeting S01 vs S02 Comparison" data-testid="s01-s02-comparison">
          <h3>Post-Meeting S01 (Streaming) vs S02 (Batch) Comparison by Track / Epoch</h3>
          <p>
            Batch Job: <strong>{status.job?.status}</strong> ·
            Merge Status: <strong>{transcripts?.merged?.status||status.result?.merge_status||'BLOCKED'}</strong> ·
            WER / CER: <strong>NOT MEASURED</strong> (no verified ground-truth reference transcript)
          </p>
          {(status.tracks||[]).map(t=>{
            const s01Rows=liveSegments.filter(r=>r.track_id===t.track_id&&r.disposition!=='RETRACTED');
            const s02Doc=(transcripts?.individual||[]).find(d=>d.track_id===t.track_id);
            return (
              <div key={`cmp-${t.track_id}`} style={{padding:10,marginBottom:10,border:'1px solid #cbd5e1',borderRadius:6}}>
                <h4>
                  Track {t.track_id.slice(0,8)} · Owner: {t.participant_id} · Epoch {t.recording_epoch} ·
                  Audio: {t.status} ({t.persisted_samples??t.sample_count} samples) ·
                  S02 Batch: {s02Doc?.status||status.job?.status}
                </h4>
                <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(280px, 1fr))',gap:12}}>
                  <div>
                    <h5>Streaming S01 ({s01Rows.length} segments)</h5>
                    {s01Rows.length===0?<p>No S01 segments.</p>:(
                      <ul>
                        {s01Rows.map(r=>(
                          <li key={r.segment_id}>
                            <code>{r.segment_id}</code> r{r.revision} ({r.status}) [{r.source_sample_start}..{r.source_sample_end}): {mask(r.text)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div>
                    <h5>Batch S02 ({s02Doc?.segments?.length??0} segments)</h5>
                    {s02Doc?.error&&<p>{s02Doc.error}</p>}
                    {s02Doc?.audio_source&&s02Doc?.playback_allowed&&(
                      <audio controls preload="none" src={`${origin}/pilot/${meetingId}/audio/${t.track_id}`}/>
                    )}
                    {privacyMask?<p>[REDACTED — PRIVACY MODE]</p>:s02Doc?<PilotSubtitles track={s02Doc}/>:<p>Batch transcript unavailable.</p>}
                  </div>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {status?.demo_enabled&&(
        <section aria-label="Telemetry Evaluation Export" data-testid="telemetry-evaluation-section">
          <h3>Telemetry &amp; Evaluation Summary (Text-Free)</h3>
          <button type="button" data-testid="load-evaluation-btn" onClick={onLoadEvaluation}>
            Load / Refresh Evaluation Telemetry
          </button>
          {evaluation&&(
            <>
              <button
                type="button"
                data-testid="download-evaluation-btn"
                onClick={()=>downloadBlob(`mia-evaluation-${meetingId}.json`,JSON.stringify(evaluation,null,2))}
              >
                Download Evaluation JSON (Telemetry only)
              </button>
              <p>
                Durable Store ACK p50/p95: <strong>{evaluation.measurements?.durable_store_ack_ms?.p50_ms?.toFixed?.(2)??'null'} / {evaluation.measurements?.durable_store_ack_ms?.p95_ms?.toFixed?.(2)??'null'} ms</strong> (n={evaluation.measurements?.durable_store_ack_ms?.n??0}) ·
                Client ACK RTT p50/p95: <strong>{evaluation.measurements?.client_ack_rtt_ms?.p50_ms?.toFixed?.(2)??'null'} / {evaluation.measurements?.client_ack_rtt_ms?.p95_ms?.toFixed?.(2)??'null'} ms</strong> (n={evaluation.measurements?.client_ack_rtt_ms?.n??0})
              </p>
              <p>
                S01 PARTIAL Latency p50/p95: <strong>{evaluation.measurements?.s01_latency_by_status?.PARTIAL?.p50_ms?.toFixed?.(1)??'null'} / {evaluation.measurements?.s01_latency_by_status?.PARTIAL?.p95_ms?.toFixed?.(1)??'null'} ms</strong> (n={evaluation.measurements?.s01_latency_by_status?.PARTIAL?.n??0}) ·
                S01 FINAL Latency p50/p95: <strong>{evaluation.measurements?.s01_latency_by_status?.FINAL?.p50_ms?.toFixed?.(1)??'null'} / {evaluation.measurements?.s01_latency_by_status?.FINAL?.p95_ms?.toFixed?.(1)??'null'} ms</strong> (n={evaluation.measurements?.s01_latency_by_status?.FINAL?.n??0})
              </p>
              <p>
                Max Observed Backlog: <strong>{Number(evaluation.measurements?.backlog?.observed_peak_seconds||0).toFixed(2)} s</strong> ·
                S01 Worker Calls: <strong>{evaluation.measurements?.inference_activity?.s01_worker_calls??0}</strong> ·
                Batch Enqueues: <strong>{evaluation.measurements?.inference_activity?.batch_enqueues??0}</strong> ·
                Gates: UI=<strong>{evaluation.gates?.ui}</strong>, Tests=<strong>{evaluation.gates?.software_tests}</strong>, ML=<strong>{evaluation.gates?.actual_ml_integration}</strong>, Physical=<strong>{evaluation.gates?.physical_microphones}</strong>
              </p>
            </>
          )}
        </section>
      )}
    </div>
  );
}
