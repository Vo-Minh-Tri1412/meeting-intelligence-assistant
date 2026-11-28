import { randomUUID } from 'node:crypto';

export function createMlSnapshotConsumer({
  store,
  streaming,
  analysisWorker = () => streaming,
  prepareManualAnalysis,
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
      scope: JSON.stringify([identity, Boolean(fixture), policy]),
      lastJournalHead: 0,
      lastSyncRevision: 0,
      clockRevisionResets: 0,
      mappedSegments: new Map(),
      unmappedSegments: new Map(),
      seenState: new Map(),
      pendingIds: new Set(),
      routerSkippedRevisions: new Map(),
      unconfirmedExchanges: [],
      lastSnapshotMeta: null,
      lastExchange: null,
      lastReceipt: null,
      lastError: null,
      polling: null,
    };
    const db = analysisWorker(meetingId).journal(meetingId).db;
    db.exec(`CREATE TABLE IF NOT EXISTS consumer_pages(
        scope TEXT NOT NULL, exchange_id TEXT PRIMARY KEY, request_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS consumer_ack(
        scope TEXT, segment TEXT, revision INTEGER, PRIMARY KEY(scope, segment));
      CREATE TABLE IF NOT EXISTS consumer_router_skip(
        scope TEXT NOT NULL, segment TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(scope, segment));
      CREATE TABLE IF NOT EXISTS consumer_retractions(
        scope TEXT NOT NULL, segment TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(scope, segment));`);
    for (const { segment, revision } of db.prepare(
      'SELECT segment, revision FROM consumer_router_skip WHERE scope=?'
    ).iterate(c.scope)) {
      c.routerSkippedRevisions.set(segment, revision);
    }
    for (const { segment, revision } of db.prepare(
      'SELECT segment, revision FROM consumer_retractions WHERE scope=?'
    ).iterate(c.scope)) {
      c.seenState.set(segment, { revision, retracted: true });
    }
    // Rehydrate only this consumer's accepted, immutable pages. No ASR or external call.
    for (const page of db.prepare(`SELECT p.exchange_id,p.request_id,s.response,e.payload_sha256,e.delivery_status
        FROM consumer_pages p JOIN snapshots s ON s.identity=? AND s.k=p.request_id
        LEFT JOIN exchanges e ON e.exchange_id=p.exchange_id WHERE p.scope=? ORDER BY p.rowid`).iterate(identity,c.scope)) {
      const snap = JSON.parse(page.response);
      applyPage(c,{...page,snapshot:snap,is_fixture:fixture});
      c.sinceCursor=snap.next_cursor;
      if (['DELIVERED_TO_ML','FIXTURE_RECEIPT_CONFIRMED'].includes(page.delivery_status)) {
        c.unconfirmedExchanges=c.unconfirmedExchanges.filter(e=>e.exchange_id!==page.exchange_id);
        c.lastReceipt={exchange_id:page.exchange_id,request_id:page.request_id,payload_sha256:page.payload_sha256,
          delivery_status:page.delivery_status,is_fixture:fixture};
      }
    }
    for(const row of db.prepare('SELECT segment,revision FROM consumer_ack WHERE scope=?').iterate(c.scope)){
      if(c.seenState.get(row.segment)?.revision===row.revision)c.pendingIds.delete(row.segment);
    }
    states.set(meetingId, c);
    return c;
  }

  async function requestPageWithRetry(c, query) {
    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await liveDemo.pullMlSnapshot(c.meetingId, query, service, checkCapacity, analysisWorker(c.meetingId));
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

    for(const [bucket, rows] of [[c.mappedSegments,snap.segments],[c.unmappedSegments,snap.unmapped_segments]]){
      for(const raw of rows || []){
        if(!raw.segment_id)continue;
        const seg=normalizeSegment(raw), key=seg.segment_id, previous=c.seenState.get(key);
        if(previous && previous.revision>=seg.revision)continue;
        c.mappedSegments.delete(key);
        c.unmappedSegments.delete(key);
        c.pendingIds.delete(key);
        c.seenState.set(key,{revision:seg.revision,retracted:seg.disposition==='RETRACTED'});
        if(seg.disposition==='RETRACTED')continue;
        if(bucket===c.unmappedSegments){seg.start_ms=null;seg.end_ms=null;}
        bucket.set(key,seg);
        if (seg.is_final && seg.text?.trim() && seg.revision > (c.routerSkippedRevisions.get(key) ?? 0)) {
          c.pendingIds.add(key);
        }
      }
    }
    c.unconfirmedExchanges.push({exchange_id:page.exchange_id,request_id:page.request_id,payload_sha256:page.payload_sha256});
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
      trackClocks: Object.fromEntries((state?.tracks || []).map(t => [t.track_id, {
        openedAt: t.created_at, rate: t.sample_rate,
      }])),
      status: unmapped.length ? "PARTIAL" : meta.status,
      policy: meta.policy,
      window: meta.window,
      coverage: meta.coverage,
      has_more: meta.has_more,
      segments: mapped,
      unmapped_segments: unmapped,
      pendingSegmentIds: [...c.pendingIds],
      retractedRevisions: [...c.seenState].flatMap(([id, head]) => head.retracted ? [[id, head.revision]] : []),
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

    const journal = analysisWorker(c.meetingId).journal(c.meetingId);
    const journalHead = journal.db.prepare("SELECT coalesce(max(id),0) AS head FROM events").get()?.head || 0;
    const syncRevision = state.sync_revision || 0;

    const coverageVersion=JSON.stringify([state.phase,state.turns?.map(t=>[t.turn_id,t.approvedAt,t.endedAt]),
      state.tracks.map(t=>[t.track_id,t.bytes,t.failure,t.capture_error,t.closed,journal.mark(t.track_id)?.finalized])]);
    const db=journal.db;
    const intentKey='consumer-intent:'+c.scope;
    const pending=db.prepare('SELECT v FROM settings WHERE k=?').get(intentKey);
    if(!force && !pending && c.coverageVersion===coverageVersion && !c.lastSnapshotMeta?.has_more && c.lastJournalHead===journalHead && c.lastSyncRevision===syncRevision){
      const cached=buildPayload(c,state);
      if(!c.published){c.published=true;liveAnalyzer?.ingestMultiTrackSnapshot?.(c.meetingId,cached);}
      return cached;
    }
    let intent=pending ? JSON.parse(pending.v) : null;
    let reset=false;
    let catchUp=false;
    let resumedPagination=Boolean(c.lastSnapshotMeta?.has_more);
    try{
      do{
        if(!intent){
          const query=!reset && c.sinceCursor ? {since_cursor:c.sinceCursor} : {start_ms:0,end_ms:null};
          intent={reset,head:journalHead,sync:syncRevision,query:{...query,policy:c.policy,request_id:randomUUID()}};
          db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(intentKey,JSON.stringify(intent));
        }
        let page;
        try{page=await requestPageWithRetry(c,intent.query);}
        catch(error){
          if(error.status!==409 || !intent.query.since_cursor || !/Clock revision/i.test(error.message))throw error;
          reset=true;intent=null;continue;
        }
        db.exec('BEGIN IMMEDIATE');
        try{
          if(intent.reset){
            db.prepare('DELETE FROM consumer_pages WHERE scope=?').run(c.scope);
            db.prepare('DELETE FROM consumer_ack WHERE scope=?').run(c.scope);
          }
          db.prepare('INSERT INTO consumer_pages VALUES(?,?,?)').run(c.scope,page.exchange_id,page.request_id);
          const saveRetraction = db.prepare(`INSERT INTO consumer_retractions VALUES(?,?,?)
            ON CONFLICT(scope,segment) DO UPDATE SET revision=MAX(revision,excluded.revision)`);
          for (const row of [...(page.snapshot.segments || []), ...(page.snapshot.unmapped_segments || [])]) {
            if (row.disposition === 'RETRACTED' && row.segment_id) {
              saveRetraction.run(c.scope, row.segment_id, row.revision || 1);
            }
          }
          db.prepare('DELETE FROM settings WHERE k=?').run(intentKey);
          db.exec('COMMIT');
        }catch(error){db.exec('ROLLBACK');throw error;}
        if(intent.reset){
          c.clockRevisionResets++;
          c.mappedSegments.clear();c.unmappedSegments.clear();c.pendingIds.clear();
          for (const [id, head] of c.seenState) if (!head.retracted) c.seenState.delete(id);
          c.unconfirmedExchanges=[];c.lastReceipt=null;
        }
        applyPage(c,page);
        c.sinceCursor=page.snapshot.next_cursor;
        catchUp=intent.head!==journalHead || intent.sync!==syncRevision;
        if (resumedPagination && !page.snapshot.has_more) {
          // The recovered page cursor was pinned to an older journal head.
          catchUp = true;
          resumedPagination = false;
        }
        intent=null;reset=false;
      }while(reset || catchUp || c.lastSnapshotMeta.has_more);
      // A FINAL committed during an awaited pull belongs to the next poll.
      c.lastJournalHead=journalHead;
      c.lastSyncRevision=syncRevision;
      c.coverageVersion=coverageVersion;
      c.lastError=null;
    }catch(error){c.lastError=String(error.message || error).slice(0,240);throw error;}

    const payload = buildPayload(c, store.load(c.meetingId) || state);
    c.published=true;
    liveAnalyzer?.ingestMultiTrackSnapshot?.(c.meetingId, payload);
    return payload;
  }

  async function poll(meetingId, options = {}) {
    if (!isMultiTrack(meetingId)) return null;
    const c = ensure(meetingId);
    while(c.polling)await c.polling;
    const p = runPoll(c, options);
    c.polling = p;
    try {
      return await p;
    } finally {
      if (c.polling === p) c.polling = null;
    }
  }

  function markRouterSkipped(meetingId, consumed) {
    const c = ensure(meetingId);
    const db = analysisWorker(meetingId).journal(meetingId).db;
    // Router decisions apply to transcript revisions and survive a clock-only rebuild.
    const save = db.prepare(`INSERT INTO consumer_router_skip VALUES (?, ?, ?)
      ON CONFLICT(scope, segment) DO UPDATE SET revision = MAX(revision, excluded.revision)`);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [id, { revision }] of consumed) save.run(c.scope, id, revision);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    for (const [id, { revision }] of consumed) {
      const skippedRevision = Math.max(c.routerSkippedRevisions.get(id) ?? 0, revision);
      c.routerSkippedRevisions.set(id, skippedRevision);
      if (c.seenState.get(id)?.revision === skippedRevision) c.pendingIds.delete(id);
    }
    return getState(meetingId);
  }

  function confirmPendingReceipts(meetingId, consumed, throughExchange){
    const c=states.get(meetingId);
    if(!c)return null;
    const end=c.unconfirmedExchanges.findIndex(ex=>ex.exchange_id===throughExchange);
    let receipt=end<0&&c.lastReceipt?.exchange_id===throughExchange?c.lastReceipt:null;
    if(end<0&&!receipt)return null;
    const db=analysisWorker(meetingId).journal(meetingId).db;
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const ex of c.unconfirmedExchanges.slice(0,end+1)){
        receipt=liveDemo.confirmMlReceipt(meetingId,ex,service,analysisWorker(meetingId));
      }
      const acknowledge=db.prepare(`INSERT INTO consumer_ack VALUES(?,?,?)
        ON CONFLICT(scope, segment) DO UPDATE SET revision = MAX(revision, excluded.revision)`);
      for(const [key,seg] of consumed)acknowledge.run(c.scope,key,seg.revision);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    c.unconfirmedExchanges.splice(0,end+1);
    for(const [key,seg] of consumed){
      if(c.seenState.get(key)?.revision===seg.revision)c.pendingIds.delete(key);
    }
    c.lastReceipt=receipt;
    return receipt;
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
    prepareManualAnalysis,
    poll,
    markRouterSkipped,
    confirmPendingReceipts,
    getState,
    setAnalyzer,
    service,
    _states: states,
  };
}
