// Live meeting analysis: buffers live ASR segments per meeting, periodically
// runs the existing transcript job, merges proposals into persistent "cards"
// and broadcasts changes to the meeting room over socket.io.
import { randomUUID } from "node:crypto";
import { draftChanged, findMatchingCard, normalizeTitle } from "./dedupe.js";
import { buildRouterInput, recentTranscript } from "./routerInput.js";
import { multitrackEvidence, precedingContext, takeAnalysisBatch } from "./analysisWindow.js";

export const INTERVAL_CHOICES = [30000, 60000, 120000];
const HISTORY_LIMIT = 5;
const TRIGGER_PREFIX = "tro ly phan tich";
const QUOTE_LIMIT = 200;

/**
 * Users never see the transcript, so each source reference carries the words it points to:
 * a quote the model left out is filled in from the server's own segment text (shortened).
 */
export function withQuotes(draft, segments) {
  if (!Array.isArray(draft?.source_refs)) return draft;
  const source_refs = draft.source_refs.map((ref) => {
    if (!ref?.segment_id || String(ref.quote || "").trim()) return ref;
    const text = String(segments.get(ref.segment_id)?.text || "").replace(/\s+/g, " ").trim();
    if (!text) return ref;
    return { ...ref, quote: text.length > QUOTE_LIMIT ? `${text.slice(0, QUOTE_LIMIT - 1).trimEnd()}…` : text };
  });
  return { ...draft, source_refs };
}

function hasMeetingTimestamps({ start_ms, end_ms }) {
  return Number.isFinite(start_ms) && Number.isFinite(end_ms);
}

function isTriggerPhrase(text) {
  const words = text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu);
  // Keep the last word's accent distinction: “ngày mai” is not “ngay”.
  return words?.[4] === "ngay" && normalizeTitle(words.slice(0, 4).join(" ")) === TRIGGER_PREFIX;
}

async function routeAutomatic(router, input, timeoutMs) {
  if (!router) return { reason: "unavailable" };
  let timer;
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ reason: "timeout" }), timeoutMs);
    });
    const result = await Promise.race([
      Promise.resolve().then(() => router(input)),
      timeout,
    ]);
    const selected = typeof result === "string" ? { decision: result } : result;
    if (!selected?.reason && !["non", "fast", "deep"].includes(selected?.decision)) {
      return { version: selected?.version, reason: "invalid_decision" };
    }
    return selected;
  } catch {
    return { reason: "error" };
  } finally {
    clearTimeout(timer);
  }
}

export function createLiveAnalyzer({
  io,
  store,
  runJob,
  loadMeeting,
  loadContext,
  findOverlaps = () => [],
  profile = "fast",
  router = null,
  routerMode = router ? "active" : "off",
  routerTimeoutMs = 1000,
  defaultIntervalMs = 60000,
  autoByDefault = true,
  llmConfigured = null,
  tickMs = 5000,
  now = () => Date.now(),
  roomSize = (meetingId) =>
    (io.sockets?.adapter?.rooms?.get(`meeting:${meetingId}`)?.size || 0) +
    (io.sockets?.adapter?.rooms?.get(`pilot:${meetingId}`)?.size || 0),
  mlConsumer = null,
}) {
  const states = new Map();
  const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
  const emit = (meetingId, event, payload) => io.to(`protected:meeting:${meetingId}`).emit(event, payload);

  function ensure(meetingId) {
    let s = states.get(meetingId);
    if (s) return s;
    s = {
      meetingId, segments: new Map(), pending: new Map(), windowStart: null, lastRunAt: null,
      phraseSegments: new Set(), pendingPhrase: false,
      running: false, auto: autoByDefault, intervalMs: defaultIntervalMs, lastError: null,
      originMs: null, cards: new Map(),
      isMultiTrack: false, multiTrackSnapshot: null,
    };
    s.ready = store.loadCards(meetingId)
      .then((rows) => rows.forEach((c) => s.cards.set(c.id, c)))
      .catch(() => {});
    s.timer = setInterval(() => tick(s), tickMs);
    s.timer.unref?.();
    states.set(meetingId, s);
    return s;
  }

  function status(s) {
    const base = s.lastRunAt ?? s.windowStart;
    const mt = s.multiTrackSnapshot;
    return {
      meetingId: s.meetingId,
      state: s.running ? "analyzing" : s.lastError ? "error" : s.auto ? "idle" : "paused",
      auto: s.auto,
      intervalMs: s.intervalMs,
      lastRunAt: iso(s.lastRunAt),
      nextRunAt: s.auto && s.pending.size && base != null ? iso(base + s.intervalMs) : null,
      lastError: s.lastError,
      pendingSegments: s.pending.size,
      segmentCount: s.segments.size,
      ...(s.isMultiTrack ? {
        captureMode: "MULTITRACK",
        externalInference: s.externalInference || (llmConfigured===false?"LLM_NOT_CONFIGURED":"NOT_VERIFIED"),
        policy: mt?.policy || "FINAL_ONLY",
        snapshotStatus: mt?.status || "PARTIAL",
        mappedCount: mt?.segments?.length || 0,
        unmappedCount: mt?.unmapped_segments?.length || 0,
        clockRevisionResets: mt?.clockRevisionResets || 0,
        lastExchange: mt?.lastExchange || null,
        lastReceipt: mt?.lastReceipt || null,
      } : {}),
    };
  }
  const emitStatus = (s) => emit(s.meetingId, "live:status", status(s));

  function tick(s) {
    if (!s.running && roomSize(s.meetingId) === 0) return dispose(s.meetingId);
    if (!s.auto || s.running || !s.pending.size) return;
    if (s.pendingPhrase) return run(s, "phrase", null);
    if (now() - (s.lastRunAt ?? s.windowStart) >= s.intervalMs) return run(s, "auto", null);
  }

  function runQueuedPhrase(s) {
    if (s.auto && !s.running && s.pendingPhrase && roomSize(s.meetingId) > 0) {
      void run(s, "phrase", null);
    }
  }

  function onTranscript(meetingId, event) {
    const seg = event?.segment;
    if (mlConsumer?.isMultiTrack(meetingId)) return;
    if (!seg?.segment_id || !seg.is_final || typeof seg.text !== "string" || !seg.text.trim()) return;
    const s = ensure(meetingId);
    const prev = s.segments.get(seg.segment_id);
    if (prev && seg.revision <= prev.revision) return;
    const final = {
      segment_id: seg.segment_id, revision: seg.revision, start_ms: seg.start_ms,
      end_ms: seg.end_ms, speaker_id: seg.speaker_id, text: seg.text, is_final: seg.is_final,
    };
    s.segments.set(seg.segment_id, final);
    if (s.originMs == null) s.originMs = now() - (seg.start_ms || 0);
    if (s.windowStart == null) s.windowStart = now();
    const wasEmpty = !s.pending.size;
    s.pending.set(seg.segment_id, final);
    if (s.auto && !s.phraseSegments.has(seg.segment_id) && isTriggerPhrase(seg.text)) {
      s.phraseSegments.add(seg.segment_id);
      s.pendingPhrase = true;
      runQueuedPhrase(s);
    }
    if (wasEmpty && !s.running) emitStatus(s);
  }

  function ingestMultiTrackSnapshot(meetingId, snap) {
    if (!snap) return;
    const s = ensure(meetingId);
    s.isMultiTrack = true;
    s.multiTrackSnapshot = snap;
    if (snap.meetingStartedAt) {
      const parsed = Date.parse(snap.meetingStartedAt);
      if (Number.isFinite(parsed)) s.originMs = parsed;
    }
    if (s.originMs == null) s.originMs = now();

    const nextSegments = new Map();
    const all = [...(snap.segments || []), ...(snap.unmapped_segments || [])];
    for (const seg of all) {
      if (!seg?.segment_id || seg.disposition === "RETRACTED" || !String(seg.text || "").trim()) continue;
      nextSegments.set(seg.segment_id, {
        ...seg,
        segment_id: seg.segment_id,
        revision: seg.revision || 1,
        start_ms: seg.clock_status==="VALIDATED_RELATIVE" && Number.isFinite(seg.start_ms) ? seg.start_ms : null,
        end_ms: seg.clock_status==="VALIDATED_RELATIVE" && Number.isFinite(seg.end_ms) ? seg.end_ms : null,
        speaker_id: seg.speaker_id ?? null,
        text: seg.text,
        is_final: seg.status ? String(seg.status).toUpperCase() === "FINAL" : Boolean(seg.is_final ?? true),
      });
    }
    s.segments = nextSegments;

    for (const key of [...s.pending.keys()]) {
      if (!s.segments.has(key)) s.pending.delete(key);
    }
    const wasEmpty = !s.pending.size;
    for (const segId of snap.pendingSegmentIds || []) {
      const item = s.segments.get(segId);
      if (!item) continue;
      s.pending.set(segId, item);
      if (s.auto && !s.phraseSegments.has(segId) && isTriggerPhrase(item.text)) {
        s.phraseSegments.add(segId);
        s.pendingPhrase = true;
      }
    }
    if (s.pending.size && s.windowStart == null) s.windowStart = now();
    if (s.pendingPhrase) runQueuedPhrase(s);
    if ((wasEmpty && s.pending.size && !s.running) || !s.running) emitStatus(s);
  }

  function mergeDraft(s, draft, run, context) {
    const isEvent = draft.operation?.endsWith("_event");
    const conflicts = isEvent && draft.start && draft.end
      ? findOverlaps(context?.events || [], draft.start, draft.end, draft.target_id || null)
      : [];
    const t = iso(now());
    const existing = findMatchingCard(s.cards.values(), draft);
    if (!existing) {
      const id = `live-${randomUUID()}`;
      const card = {
        id, meetingId: s.meetingId, status: "pending", proposal: { ...draft, proposal_id: id },
        llmIds: [draft.proposal_id], conflicts, version: 1, history: [], createdAt: t, updatedAt: t,
        firstRunId: run.id, lastRunId: run.id, decidedBy: null, decidedAt: null,
      };
      s.cards.set(id, card);
      run.newIds.push(id);
      return { change: "new", card };
    }
    if (!existing.llmIds.includes(draft.proposal_id)) {
      existing.llmIds = [...existing.llmIds, draft.proposal_id].slice(-20);
    }
    existing.lastRunId = run.id;
    if (existing.status !== "pending" || !draftChanged(existing.proposal, draft)) {
      return { change: "seen", card: existing };
    }
    existing.history = [
      ...existing.history,
      { version: existing.version, proposal: existing.proposal, replacedAt: t, runId: run.id },
    ].slice(-HISTORY_LIMIT);
    existing.proposal = { ...draft, proposal_id: existing.id };
    existing.version += 1;
    existing.conflicts = conflicts;
    existing.updatedAt = t;
    run.updatedIds.push(existing.id);
    return { change: "updated", card: existing };
  }

  async function run(s, trigger, requestedBy) {
    if (s.running || s.pollingForAnalysis) return { ok: false, message: "Analysis in progress, please wait." };
    if (mlConsumer?.isMultiTrack(s.meetingId)) {
      s.pollingForAnalysis = true;
      try {
        if (trigger === "manual") await mlConsumer.prepareManualAnalysis?.(s.meetingId);
        await mlConsumer.poll(s.meetingId, { force: trigger === "manual" && !s.segments.size });
      } catch (error) {
        s.lastError = String(error?.message || error).slice(0, 300);
        emitStatus(s);
        return { ok: false, message: s.lastError };
      } finally {
        s.pollingForAnalysis = false;
      }
    }
    const mt = s.isMultiTrack ? s.multiTrackSnapshot : null;
    const history = s.segments.values();
    const segments = recentTranscript(mt ? [...history].filter(hasMeetingTimestamps) : history);
    if (mt && llmConfigured === false) return {ok:false,message:"LLM_NOT_CONFIGURED"};
    if (!s.segments.size) return { ok: false, message: "No transcript to analyze yet." };
    if (!s.pending.size) return { ok: false, message: "No new transcript to analyze yet." };
    const pendingIds = new Set(s.pending.keys());
    let consumed = takeAnalysisBatch(s.pending);
    let background = precedingContext(s.segments.values(), consumed, pendingIds);
    const evidenceFor = (batch) => mt ? multitrackEvidence(mt, batch) : { segments: [...batch.values()] };
    let evidence = evidenceFor(consumed);
    const restore = (entries) => {
      const retained = [];
      for (const [id, segment] of entries) {
        const latest = s.segments.get(id);
        if (latest?.revision === segment.revision) retained.push([id, latest]);
      }
      s.pending = new Map([...retained, ...s.pending]);
    };
    s.running = true;
    for (const id of consumed.keys()) s.pending.delete(id);
    s.pendingPhrase = false;
    s.lastRunAt = now();
    emitStatus(s);
    const run = {
      id: randomUUID(), meetingId: s.meetingId, trigger, requestedBy, startedAt: iso(s.lastRunAt),
      finishedAt: null, status: "ok", error: null, segmentCount: consumed.size,
      summary: null, questions: [], result: null, newIds: [], updatedIds: [],
      technicalSuggestions: [], profile, routerDecision: null, routerFallback: null,
      routerMode: trigger === "auto" ? routerMode : null, routerVersion: null, routerLatencyMs: null,
      ...(mt ? {
        snapshotStatus: mt.status,
        mappedCount: evidence.segments.length,
        unmappedCount: evidence.unmapped_segments.length,
        mlReceipt: null,
      } : {}),
    };
    try {
      await s.ready;
      if (trigger === "auto" && routerMode !== "off" && (!mt || [...consumed.values()].every(hasMeetingTimestamps))) {
        const started = performance.now();
        const input = buildRouterInput(segments, consumed.values(), s.cards.values());
        const route = await routeAutomatic(router, input, routerTimeoutMs);
        run.routerLatencyMs = Math.round(performance.now() - started);
        run.routerDecision = route.decision ?? null;
        run.routerVersion = route.version ?? null;
        run.routerFallback = route.reason ?? null;
        if (routerMode === "active" && route.qualified === false && !run.routerFallback) {
          run.routerMode = "observe";
          run.routerFallback = "unqualified";
        }
        const useDecision = run.routerMode === "active" && !run.routerFallback;
        if (useDecision && route.decision === "non") {
          if (mt && mlConsumer) {
            s.multiTrackSnapshot = mlConsumer.markRouterSkipped(s.meetingId, consumed);
            for (const [id, { revision }] of consumed) {
              if (s.pending.get(id)?.revision === revision) s.pending.delete(id);
            }
          }
          run.profile = null;
          run.status = "skipped";
          s.lastError = null;
          return { ok: true, run };
        }
        if (useDecision) run.profile = route.decision;
      }
      const meeting = await loadMeeting(s.meetingId);
      const context = await loadContext(meeting?.owner?.emailId || "", meeting);
      let result;
      for (;;) {
        result = await runJob({
          meetingId: s.meetingId,
          profile: run.profile,
          meetingStartedAt: mt?.meetingStartedAt || iso(s.originMs),
          ...(mt ? { status: mt.status, policy: mt.policy, window: mt.window, has_more: mt.has_more } : {}),
          ...evidence,
          contextSegments: background,
          workspaceContext: context,
          analysisMode: "live",
        });
        // This code means the worker rejected the local prompt before sending an inference request.
        if (result?.assistant_error_code !== "input_budget_exceeded") break;
        if (background.length) {
          background = [];
        } else if (consumed.size > 1) {
          const entries = [...consumed];
          const count = Math.ceil(entries.length / 2);
          restore(entries.slice(count));
          consumed = new Map(entries.slice(0, count));
          evidence = evidenceFor(consumed);
          run.segmentCount = consumed.size;
          if (mt) {
            run.mappedCount = evidence.segments.length;
            run.unmappedCount = evidence.unmapped_segments.length;
          }
        } else {
          break;
        }
      }
      const batch = result?.proposal_batch;
      if (result?.assistant_status === "failed" || !batch) {
        throw new Error(result?.assistant_error || "The analysis worker returned no proposal batch.");
      }
      run.summary = batch.summary || result.assistant_response || null;
      run.questions = batch.questions || [];
      run.result = batch.result || null;
      run.technicalSuggestions = Array.isArray(result?.technical_suggestions)
        ? result.technical_suggestions : [];
      const changes = (batch.proposals || []).map((d) => mergeDraft(s, withQuotes(d, s.segments), run, context));
      await Promise.all(changes.map((c) => store.saveCard(c.card)));
      if (mt && mlConsumer) {
        const sameClock = mt.clockRevisionResets === mlConsumer.getState(s.meetingId)?.clockRevisionResets;
        const receipt = sameClock
          ? mlConsumer.confirmPendingReceipts(s.meetingId, consumed, mt.lastExchange?.exchange_id)
          : null;
        const hasProviderResponse = result.llm_response_id || result.gemini_response_id;
        s.externalInference = mlConsumer.service.fixture ? "FIXTURE_ONLY"
          : hasProviderResponse ? "LLM_COMPLETED" : "NOT_VERIFIED";
        run.externalInference = s.externalInference;
        const latestState = mlConsumer.getState(s.meetingId);
        if (latestState) s.multiTrackSnapshot = latestState;
        if (receipt) run.mlReceipt = receipt;
        for(const [id,seg] of consumed){
          if(s.pending.get(id)?.revision===seg.revision && mt.clockRevisionResets===latestState?.clockRevisionResets)s.pending.delete(id);
        }
      }
      const visible = changes.filter((c) => c.change !== "seen");
      if (visible.length) emit(s.meetingId, "live:proposals", { meetingId: s.meetingId, runId: run.id, changes: visible });
      s.lastError = null;
    } catch (error) {
      run.status = "failed";
      run.error = String(error?.message || error).slice(0, 300);
      s.lastError = run.error;
      restore(consumed);
    } finally {
      run.finishedAt = iso(now());
      await store.saveRun(run).catch(() => {});
      s.running = false;
      emit(s.meetingId, "live:run", run);
      emitStatus(s);
      runQueuedPhrase(s);
    }
    return { ok: run.status === "ok", run, message: run.error || undefined };
  }

  async function snapshot(meetingId) {
    const s = ensure(meetingId);
    if (mlConsumer?.isMultiTrack(meetingId)) {
      const payload = await mlConsumer.poll(meetingId).catch(() => null);
      if (payload && !s.multiTrackSnapshot) ingestMultiTrackSnapshot(meetingId, payload);
    }
    await s.ready;
    const runs = await store.listRuns(meetingId).catch(() => []);
    return { status: status(s), cards: [...s.cards.values()], runs };
  }

  function updateSettings(meetingId, { auto, intervalMs } = {}) {
    const s = ensure(meetingId);
    if (intervalMs !== undefined) {
      if (!INTERVAL_CHOICES.includes(intervalMs)) return { ok: false, message: "Invalid interval." };
      s.intervalMs = intervalMs;
    }
    if (auto !== undefined) {
      s.auto = Boolean(auto);
      if (!s.auto) s.pendingPhrase = false;
    }
    emitStatus(s);
    return { ok: true, status: status(s) };
  }

  /** status: "applied" | "dismissed" | "pending" (undo a dismiss). */
  async function decide(meetingId, cardId, nextStatus, email, extra = {}) {
    const s = ensure(meetingId);
    await s.ready;
    const card = s.cards.get(cardId);
    if (!card) return { ok: false, message: "Proposal not found." };
    if (card.status === nextStatus) return { ok: true, card };
    const allowed = card.status === "pending" || (card.status === "dismissed" && nextStatus === "pending");
    if (!allowed) return { ok: false, message: "This proposal has already been handled." };
    Object.assign(card, extra, {
      status: nextStatus,
      decidedBy: nextStatus === "pending" ? null : email,
      decidedAt: nextStatus === "pending" ? null : iso(now()),
    });
    await store.saveCard(card);
    emit(meetingId, "live:proposal-status", { meetingId, card });
    return { ok: true, card };
  }

  function dispose(meetingId) {
    const s = states.get(meetingId);
    if (!s) return;
    clearInterval(s.timer);
    states.delete(meetingId);
  }

  function setMlConsumer(consumer) {
    mlConsumer = consumer;
    consumer?.setAnalyzer?.(api);
  }

  const api = {
    onTranscript, ingestMultiTrackSnapshot, setMlConsumer, snapshot, updateSettings, decide, dispose,
    analyzeNow: (meetingId, email) => run(ensure(meetingId), "manual", email),
    getCard: (meetingId, cardId) => states.get(meetingId)?.cards.get(cardId) || null,
    _states: states,
  };
  mlConsumer?.setAnalyzer?.(api);
  return api;
}
