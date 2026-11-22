// Multi-track S01 StreamingJournal -> ML Snapshot Consumer.
// Pulls S01 snapshots with FINAL_ONLY default policy, cursor pagination,
// deterministic request_id idempotency/retry, and 409 clock-revision resync.
// Records DELIVERED_TO_ML receipt only after real ML analysis completes.

function makeRequestId(meetingId, tag, pollSeq, pageIdx) {
  const prefix = String(meetingId || "meet").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "meet";
  return `mlc-${prefix}-${tag}-${pollSeq}-p${pageIdx}`;
}

export function createMlSnapshotConsumer({
  store,
  streaming,
  liveDemo,
  liveAnalyzer = null,
  identity = "mia-ml-snapshot-consumer",
  fixture = false,
  policy = "FINAL_ONLY",
  maxRetries = 2,
  checkCapacity = () => () => {},
}) {
  const states = new Map();
  const service = { identity, fixture: Boolean(fixture) };

  function isMultiTrack(meetingId) {
    if (!meetingId || typeof meetingId !== "string") return false;
    try {
      return Boolean(store.load(meetingId));
    } catch {
      return false;
    }
  }

  function ensure(meetingId) {
    let c = states.get(meetingId);
    if (c) return c;
    c = {
      meetingId,
      policy,
      sinceCursor: null,
      pollSeq: 0,
      lastJournalHead: 0,
      lastSyncRevision: 0,
      clockRevisionResets: 0,
      mappedSegments: new Map(),
      unmappedSegments: new Map(),
      seenState: new Map(),
      pendingIds: new Set(),
      unconfirmedExchanges: [],
      lastSnapshotMeta: null,
      lastExchange: null,
      lastReceipt: null,
      lastError: null,
      polling: null,
    };
    states.set(meetingId, c);
    return c;
  }

  async function requestPageWithRetry(c, query) {
    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await liveDemo.pullMlSnapshot(c.meetingId, query, service, checkCapacity);
      } catch (error) {
        lastError = error;
        const status = error?.status || 0;
        if ([400, 401, 403, 404, 409].includes(status)) throw error;
      }
    }
    throw lastError;
  }

  function normalizeSegment(seg) {
    return {
      ...seg,
      speaker_id: seg.speaker_id ?? null,
      speaker_attribution: seg.speaker_attribution || "UNVERIFIED_TRACK_OWNER_ONLY",
      is_final: seg.status ? String(seg.status).toUpperCase() === "FINAL" : Boolean(seg.is_final ?? true),
    };
  }

  function applyPage(c, page) {
    const snap = page.snapshot || {};
    c.lastSnapshotMeta = {
      status: snap.status || "PARTIAL",
      policy: snap.policy || c.policy,
      window: snap.window || { start_ms: 0, end_ms: null },
      coverage: Array.isArray(snap.coverage) ? snap.coverage : [],
      has_more: Boolean(snap.has_more),
    };
    c.lastExchange = {
      exchange_id: page.exchange_id,
      request_id: page.request_id,
      payload_sha256: page.payload_sha256,
      is_fixture: Boolean(page.is_fixture),
      snapshot_status: c.lastSnapshotMeta.status,
      mapped_count: (snap.segments || []).length,
      unmapped_count: (snap.unmapped_segments || []).length,
    };

    let hasNewOrUpdated = false;

    for (const raw of snap.segments || []) {
      if (!raw?.segment_id) continue;
      const seg = normalizeSegment(raw);
      const rev = Number(seg.revision || 1);
      if (String(seg.disposition || "CURRENT").toUpperCase() === "RETRACTED") {
        c.mappedSegments.delete(seg.segment_id);
        c.unmappedSegments.delete(seg.segment_id);
        c.pendingIds.delete(seg.segment_id);
        c.seenState.set(seg.segment_id, { revision: rev, clock_status: seg.clock_status, disposition: "RETRACTED" });
        continue;
      }
      const prev = c.seenState.get(seg.segment_id);
      if (prev && prev.revision > rev) continue;
      const changed = !prev || prev.revision < rev || prev.clock_status !== seg.clock_status || prev.disposition === "RETRACTED";
      c.unmappedSegments.delete(seg.segment_id);
      c.mappedSegments.set(seg.segment_id, seg);
      c.seenState.set(seg.segment_id, { revision: rev, clock_status: seg.clock_status, disposition: "CURRENT" });
      if (changed && seg.is_final && String(seg.text || "").trim()) {
        c.pendingIds.add(seg.segment_id);
        hasNewOrUpdated = true;
      }
    }

    for (const raw of snap.unmapped_segments || []) {
      if (!raw?.segment_id) continue;
      const seg = normalizeSegment(raw);
      const rev = Number(seg.revision || 1);
      if (String(seg.disposition || "CURRENT").toUpperCase() === "RETRACTED") {
        c.unmappedSegments.delete(seg.segment_id);
        c.mappedSegments.delete(seg.segment_id);
        c.pendingIds.delete(seg.segment_id);
        c.seenState.set(seg.segment_id, { revision: rev, clock_status: seg.clock_status, disposition: "RETRACTED" });
        continue;
      }
      const prev = c.seenState.get(seg.segment_id);
      if (prev && prev.revision > rev) continue;
      const changed = !prev || prev.revision < rev || prev.disposition === "RETRACTED";
      if (!c.mappedSegments.has(seg.segment_id)) {
        c.unmappedSegments.set(seg.segment_id, seg);
      }
      c.seenState.set(seg.segment_id, { revision: rev, clock_status: seg.clock_status, disposition: "CURRENT" });
      if (changed && seg.is_final && String(seg.text || "").trim()) {
        c.pendingIds.add(seg.segment_id);
        hasNewOrUpdated = true;
      }
    }

    if (
      hasNewOrUpdated ||
      (snap.segments?.length || 0) + (snap.unmapped_segments?.length || 0) > 0 ||
      c.unconfirmedExchanges.length === 0
    ) {
      if (!c.unconfirmedExchanges.some((e) => e.exchange_id === page.exchange_id)) {
        c.unconfirmedExchanges.push({
          exchange_id: page.exchange_id,
          request_id: page.request_id,
          payload_sha256: page.payload_sha256,
        });
      }
    }
  }

  function buildPayload(c, state) {
    const mapped = [...c.mappedSegments.values()].sort(
      (a, b) => (a.start_ms ?? 0) - (b.start_ms ?? 0) || String(a.track_id || "").localeCompare(String(b.track_id || "")) || String(a.segment_id || "").localeCompare(String(b.segment_id || "")),
    );
    const unmapped = [...c.unmappedSegments.values()];
    const meta = c.lastSnapshotMeta || {
      status: "PARTIAL",
      policy: c.policy,
      window: { start_ms: 0, end_ms: null },
      coverage: [],
      has_more: false,
    };
    return {
      meetingId: c.meetingId,
      meetingStartedAt: state?.created_at || null,
      status: meta.status,
      policy: meta.policy,
      window: meta.window,
      coverage: meta.coverage,
      has_more: meta.has_more,
      segments: mapped,
      unmapped_segments: unmapped,
      pendingSegmentIds: [...c.pendingIds],
      clockRevisionResets: c.clockRevisionResets,
      lastExchange: c.lastExchange,
      lastReceipt: c.lastReceipt,
      lastError: c.lastError,
    };
  }

  async function runPoll(c, { force = false } = {}) {
    let state;
    try {
      state = store.load(c.meetingId);
    } catch {
      return null;
    }
    if (!state) return null;

    const journal = streaming.journal(c.meetingId);
    const journalHead = journal.db.prepare("SELECT coalesce(max(id),0) AS head FROM events").get()?.head || 0;
    const syncRevision = state.sync_revision || 0;

    if (!force && c.sinceCursor && journalHead === c.lastJournalHead && syncRevision === c.lastSyncRevision) {
      return buildPayload(c, state);
    }
    if (!force && !c.sinceCursor && journalHead === 0) {
      return buildPayload(c, state);
    }

    c.pollSeq += 1;
    const seq = c.pollSeq;
    try {
      let page;
      if (c.sinceCursor) {
        try {
          page = await requestPageWithRetry(c, {
            since_cursor: c.sinceCursor,
            policy: c.policy,
            request_id: makeRequestId(c.meetingId, "cur", seq, 0),
          });
        } catch (error) {
          if (error?.status === 409 && /Clock revision/i.test(String(error.message || ""))) {
            c.clockRevisionResets += 1;
            c.sinceCursor = null;
            c.mappedSegments.clear();
            c.unmappedSegments.clear();
            page = await requestPageWithRetry(c, {
              start_ms: 0,
              end_ms: null,
              policy: c.policy,
              request_id: makeRequestId(c.meetingId, "resync", seq, 0),
            });
          } else {
            throw error;
          }
        }
      } else {
        page = await requestPageWithRetry(c, {
          start_ms: 0,
          end_ms: null,
          policy: c.policy,
          request_id: makeRequestId(c.meetingId, "win", seq, 0),
        });
      }

      applyPage(c, page);
      c.sinceCursor = page.snapshot?.next_cursor || null;

      let pageIdx = 1;
      while (page.snapshot?.has_more && c.sinceCursor) {
        page = await requestPageWithRetry(c, {
          since_cursor: c.sinceCursor,
          policy: c.policy,
          request_id: makeRequestId(c.meetingId, "page", seq, pageIdx++),
        });
        applyPage(c, page);
        c.sinceCursor = page.snapshot?.next_cursor || null;
      }

      c.lastJournalHead = journal.db.prepare("SELECT coalesce(max(id),0) AS head FROM events").get()?.head || journalHead;
      c.lastSyncRevision = store.load(c.meetingId)?.sync_revision || syncRevision;
      c.lastError = null;
    } catch (error) {
      c.lastError = String(error?.message || error).slice(0, 240);
      throw error;
    }

    const payload = buildPayload(c, store.load(c.meetingId) || state);
    liveAnalyzer?.ingestMultiTrackSnapshot?.(c.meetingId, payload);
    return payload;
  }

  async function poll(meetingId, options = {}) {
    if (!isMultiTrack(meetingId)) return null;
    const c = ensure(meetingId);
    if (c.polling) {
      await c.polling.catch(() => {});
      if (!options.force) {
        const state = store.load(meetingId);
        return state ? buildPayload(c, state) : null;
      }
    }
    const p = runPoll(c, options);
    c.polling = p;
    try {
      return await p;
    } finally {
      if (c.polling === p) c.polling = null;
    }
  }

  function confirmPendingReceipts(meetingId, consumedSegmentIds = null) {
    const c = states.get(meetingId);
    if (!c) return null;
    const pendingExchanges = c.unconfirmedExchanges.splice(0);
    let latestReceipt = c.lastReceipt;
    for (const ex of pendingExchanges) {
      latestReceipt = liveDemo.confirmMlReceipt(meetingId, ex, service);
    }
    c.lastReceipt = latestReceipt;
    if (Array.isArray(consumedSegmentIds)) {
      for (const segId of consumedSegmentIds) c.pendingIds.delete(segId);
    } else {
      c.pendingIds.clear();
    }
    return latestReceipt;
  }

  function getState(meetingId) {
    const c = states.get(meetingId);
    if (!c) return null;
    let state = null;
    try { state = store.load(meetingId); } catch {}
    return buildPayload(c, state);
  }

  // Hook into store.onDemoMetric so S01 FINAL/RETRACTED commits automatically trigger consumer poll
  const prevMetric = store.onDemoMetric;
  store.onDemoMetric = (event) => {
    prevMetric?.(event);
    if (
      event?.stage === "asr" &&
      event?.meetingId &&
      Array.isArray(event.rows) &&
      event.rows.some((r) => r.status === "FINAL" || r.disposition === "RETRACTED")
    ) {
      void poll(event.meetingId).catch(() => {});
    }
  };

  function setAnalyzer(analyzer) {
    liveAnalyzer = analyzer;
  }

  return {
    isMultiTrack,
    poll,
    confirmPendingReceipts,
    getState,
    setAnalyzer,
    service,
    _states: states,
  };
}
