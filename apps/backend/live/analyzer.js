// Live meeting analysis: buffers live ASR segments per meeting, periodically
// runs the existing transcript job, merges proposals into persistent "cards"
// and broadcasts changes to the meeting room over socket.io.
import { randomUUID } from "node:crypto";
import { draftChanged, findMatchingCard, normalizeTitle, sameIntent } from "./dedupe.js";
import { buildRouterInput, recentTranscript } from "./routerInput.js";
import { multitrackEvidence, precedingContext, takeAnalysisBatch } from "./analysisWindow.js";
import {
  changedEvidence, hasCurrentEvidence, patchPendingDraft, resolvesDraftTarget, restatesPendingCorrection, selectPendingCards,
} from "./pendingCards.js";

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
  pendingContextEnabled = false,
  verifyApplied = async () => null,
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
      isMultiTrack: false, multiTrackSnapshot: null, retracted: new Map(), writes: Promise.resolve(), writing: 0,
    };
    s.ready = store.loadCards(meetingId)
      .then((rows) => rows.forEach((c) => s.cards.set(c.id, c)))
      .catch(() => {});
    s.timer = setInterval(() => tick(s), tickMs);
    s.timer.unref?.();
    states.set(meetingId, s);
    return s;
  }

  function serialize(s, operation) {
    s.writing += 1;
    const next = s.writes.then(operation).finally(() => { s.writing -= 1; });
    s.writes = next.catch(() => {});
    return next;
  }

  async function persistCard(s, card, expected = null) {
    if (expected && store.replaceCard) {
      if (!await store.replaceCard(card, expected)) return false;
    } else {
      await store.saveCard(card);
    }
    s.cards.set(card.id, card);
    return true;
  }

  async function invalidateCards(s) {
    await s.ready;
    for (const card of s.cards.values()) {
      if (card.status !== "pending" || !(pendingContextEnabled || card.guardedApproval)) continue;
      const refs = changedEvidence(card.proposal.source_refs, s.segments, s.retracted);
      const affected = new Map((card.needsRecheck || []).map(ref => [ref.segment_id, ref]));
      const previousCount = affected.size;
      for (const ref of refs) affected.set(ref.segment_id, ref);
      if (affected.size === previousCount) continue;
      const next = {
        ...card, needsRecheck: [...affected.values()], guardedApproval: true,
        version: card.version + 1, updatedAt: iso(now()),
      };
      if (await persistCard(s, next, card)) emit(s.meetingId, "live:proposal-status", { meetingId: s.meetingId, card: next });
    }
  }

  // Do not wait another full interval when speech is arriving faster than one prompt can drain.
  // A short grace period collects the next fragment (often the owner or deadline).
  function nextAnalysisAt(s) {
    if (!s.auto || !s.pending.size) return null;
    const regular = (s.lastRunAt ?? s.windowStart ?? now()) + s.intervalMs;
    if (s.lastError) return regular;
    const backlog = s.catchUp || s.pending.size >= 14;
    const ready = backlog || s.actionDueAt != null;
    return ready ? Math.min(regular, Math.max((s.lastRunAt ?? 0) + 5000, backlog ? now() : s.actionDueAt)) : regular;
  }

  function noteAction(s, text) {
    if (s.actionDueAt != null) return;
    const words = normalizeTitle(text);
    if (/\b(?:ngay mai|truoc thu|han chot|deadline|se phai|giao cho|len lich|doi lich|nop bai|quay xong)\b/.test(words)) {
      s.actionDueAt = now() + 3500;
    }
  }

  function automaticReason(s, at) {
    const regular = (s.lastRunAt ?? s.windowStart ?? at) + s.intervalMs;
    if (at >= regular || s.lastError) return "interval";
    if (s.actionDueAt != null && at >= s.actionDueAt) return "action_cue";
    return "backlog";
  }

  function status(s) {
    const due = nextAnalysisAt(s);
    const mt = s.multiTrackSnapshot;
    return {
      meetingId: s.meetingId,
      state: s.running ? "analyzing" : s.lastError ? "error" : s.auto ? "idle" : "paused",
      auto: s.auto,
      intervalMs: s.intervalMs,
      routerMode,
      lastRunAt: iso(s.lastRunAt),
      nextRunAt: iso(due),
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
    if (!s.running && !s.writing && roomSize(s.meetingId) === 0) return dispose(s.meetingId);
    if (!s.auto || s.running || !s.pending.size) return;
    if (s.pendingPhrase) return run(s, "phrase", null);
    if (now() >= nextAnalysisAt(s)) return run(s, "auto", null);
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
    noteAction(s, final.text);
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
    s.retracted = new Map(snap.retractedRevisions || []);
    for (const segment of all) {
      if (segment.disposition === "RETRACTED") s.retracted.set(segment.segment_id, segment.revision);
    }
    if (pendingContextEnabled || [...s.cards.values()].some(card => card.guardedApproval)) {
      void serialize(s, () => invalidateCards(s)).catch(() => { /* retry on the next snapshot or approval */ });
    }

    for (const key of [...s.pending.keys()]) {
      if (!s.segments.has(key)) s.pending.delete(key);
    }
    const wasEmpty = !s.pending.size;
    for (const segId of snap.pendingSegmentIds || []) {
      const item = s.segments.get(segId);
      if (!item) continue;
      if (!s.pending.has(segId) && s.inFlight?.get(segId)?.revision !== item.revision) noteAction(s, item.text);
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

  function reviseCard(card, proposal, run, context) {
    const t = iso(now());
    const conflicts = proposal.start && proposal.end
      ? findOverlaps(context?.events || [], proposal.start, proposal.end, proposal.target_id || null)
      : [];
    return {
      ...card, proposal: { ...proposal, proposal_id: card.id }, conflicts,
      version: card.version + 1, updatedAt: t, lastRunId: run.id, needsRecheck: null,
      history: [...(card.history || []), { version: card.version, proposal: card.proposal, replacedAt: t, runId: run.id }]
        .slice(-HISTORY_LIMIT),
    };
  }

  async function mergeDraft(s, draft, run, context, guardedApproval) {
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
        ...(guardedApproval ? { guardedApproval: true, contextProjectId: context?.project?.id ?? null } : {}),
      };
      await persistCard(s, card);
      run.newIds.push(id);
      return { change: "new", card };
    }
    if (existing.needsRecheck) return null;
    if ((guardedApproval || existing.guardedApproval) && await verifyApplied(existing.id)) return null;
    if (guardedApproval && draft.source_refs?.length && !hasCurrentEvidence(draft.source_refs, s.segments)) return null;
    const updated = existing.status === "pending" && draftChanged(existing.proposal, draft);
    const card = {
      ...(updated ? reviseCard(existing, draft, run, context) : existing),
      llmIds: [...new Set([...(existing.llmIds || []), draft.proposal_id])].slice(-20),
    };
    if (!await persistCard(s, card, existing)) return null;
    if (!updated) return null;
    run.updatedIds.push(existing.id);
    return { change: "updated", card };
  }

  async function commitDraftUpdates(s, run, context, consumed, candidates, updates) {
    const versions = new Map(candidates.map(card => [card.card_id, card.version]));
    const changes = [];
    let rejected = 0;
    let stale = 0;
    for (const update of updates) {
      const card = s.cards.get(update.card_id);
      const refs = update.source_refs;
      if (!versions.has(update.card_id) || !hasCurrentEvidence(refs, consumed)
          || !resolvesDraftTarget(candidates, update, consumed)) {
        rejected += 1;
        continue;
      }
      const current = () => hasCurrentEvidence(refs, s.segments)
        && (card.needsRecheck || hasCurrentEvidence(card.proposal.source_refs, s.segments));
      if (!card || card.status !== "pending" || versions.get(card.id) !== card.version
          || !current() || await verifyApplied(card.id) || !current()) {
        stale += 1;
        continue;
      }
      const proposal = patchPendingDraft(card, update.changes, withQuotes(update, consumed).source_refs);
      if (!proposal || (card.needsRecheck && proposal.status !== "ready")) {
        rejected += 1;
        continue;
      }
      if (!card.needsRecheck && !draftChanged(card.proposal, proposal)) continue;
      const next = {
        ...reviseCard(card, proposal, run, context), guardedApproval: true,
        contextProjectId: card.contextProjectId ?? context?.project?.id ?? null,
      };
      if (!await persistCard(s, next, card)) {
        stale += 1;
        continue;
      }
      run.updatedIds.push(card.id);
      changes.push({ change: "updated", card: next, refs });
    }
    return { changes, rejected, stale };
  }

  async function run(s, trigger, requestedBy) {
    if (s.running || s.pollingForAnalysis) return { ok: false, message: "Analysis in progress, please wait." };
    const requestedAt = now();
    const schedulingReason = trigger === "auto" ? automaticReason(s, requestedAt) : trigger;
    s.pollingForAnalysis = true;
    try {
      if (mlConsumer?.isMultiTrack(s.meetingId)) {
        if (trigger === "manual") await mlConsumer.prepareManualAnalysis?.(s.meetingId);
        await mlConsumer.poll(s.meetingId, { force: trigger === "manual" && !s.segments.size });
      }
      if (pendingContextEnabled && s.isMultiTrack) {
        await s.writes;
        if (trigger === "manual") {
          for (const card of s.cards.values()) {
            if (card.status !== "pending") continue;
            for (const ref of card.needsRecheck || []) {
              const segment = s.segments.get(ref.segment_id);
              if (segment?.is_final && segment.revision > ref.revision) s.pending.set(ref.segment_id, segment);
            }
          }
        }
      }
    } catch (error) {
      s.lastError = String(error?.message || error).slice(0, 300);
      emitStatus(s);
      return { ok: false, message: s.lastError };
    } finally {
      s.pollingForAnalysis = false;
    }
    const mt = s.isMultiTrack ? s.multiTrackSnapshot : null;
    const draftMode = Boolean(mt && pendingContextEnabled);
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
    const annotateWindow = (run, batch) => {
      const times = [];
      let approximate = false;
      for (const seg of batch.values()) {
        if (hasMeetingTimestamps(seg)) times.push([seg.start_ms, seg.end_ms]);
        else {
          const clock = mt?.trackClocks?.[seg.track_id];
          const offset = Date.parse(clock?.openedAt) - s.originMs;
          if (!Number.isFinite(offset) || !(clock.rate > 0) || !Number.isFinite(seg.source_sample_start)
            || !Number.isFinite(seg.source_sample_end)) continue;
          times.push([offset + seg.source_sample_start * 1000 / clock.rate, offset + seg.source_sample_end * 1000 / clock.rate]);
          approximate = true;
        }
      }
      if (!times.length) { delete run.spokenWindow; return; }
      run.spokenWindow = {
        startMs: Math.max(0, Math.round(Math.min(...times.map(([a]) => a)))),
        endMs: Math.max(0, Math.round(Math.max(...times.map(([,b]) => b)))),
        approximate: approximate || times.length !== batch.size,
      };
    };
    const restore = (entries) => {
      const retained = [];
      for (const [id, segment] of entries) {
        const latest = s.segments.get(id);
        if (latest?.revision === segment.revision) retained.push([id, latest]);
      }
      s.pending = new Map([...retained, ...s.pending]);
    };
    s.running = true;
    s.inFlight = consumed;
    s.catchUp = false;
    s.actionDueAt = null;
    for (const id of consumed.keys()) s.pending.delete(id);
    s.pendingPhrase = false;
    s.lastRunAt = now();
    emitStatus(s);
    const run = {
      id: randomUUID(), meetingId: s.meetingId, trigger, requestedBy, startedAt: iso(s.lastRunAt),
      finishedAt: null, status: "ok", error: null, segmentCount: consumed.size, schedulingReason,
      latency: { snapshotMs: s.lastRunAt - requestedAt, queueMs: 0, workerMs: 0, pendingAtStart: pendingIds.size },
      summary: null, questions: [], result: null, newIds: [], updatedIds: [],
      technicalSuggestions: [], profile, routerDecision: null, routerFallback: null,
      routerMode: trigger === "auto" ? routerMode : null, routerVersion: null, routerLatencyMs: null,
      ...(draftMode ? { draftContext: { candidatesSent: 0, contextCuts: 0, rejectedUpdates: 0, staleUpdates: 0, suspectedRouterSkip: 0 } } : {}),
      ...(mt ? {
        snapshotStatus: mt.status,
        mappedCount: evidence.segments.length,
        unmappedCount: evidence.unmapped_segments.length,
        mlReceipt: null,
      } : {}),
    };
    try {
      await s.ready;
      const unmapped = Boolean(mt && ![...consumed.values()].every(hasMeetingTimestamps));
      if (trigger === "auto" && routerMode === "active" && unmapped) {
        run.routerFallback = "unverified_clock";
      } else if (trigger === "auto" && routerMode !== "off") {
        const started = performance.now();
        const input = buildRouterInput(segments, consumed.values(), s.cards.values(), { unmapped });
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
          if (draftMode) {
            const selection = selectPendingCards(s.cards, consumed, s.segments, { allowRecheck: true });
            run.draftContext.suspectedRouterSkip = Number(selection.correctionCue && selection.cards.length > 0);
          }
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
      const contextStarted = now();
      const meeting = await loadMeeting(s.meetingId);
      const context = await loadContext(meeting?.owner?.emailId || "", meeting);
      run.latency.contextMs = now() - contextStarted;
      let result;
      let candidates = [];
      for (;;) {
        if (draftMode) {
          candidates = selectPendingCards(s.cards, consumed, s.segments, {
            allowRecheck: true,
            projectId: context?.project?.id ?? null,
            restrictedProject: Boolean(meeting?.projectId && !context?.project),
          }).cards;
        }
        const submittedAt = now();
        let queueMs = 0;
        try {
          result = await runJob({
            meetingId: s.meetingId,
            profile: run.profile,
            meetingStartedAt: mt?.meetingStartedAt || iso(s.originMs),
            ...(mt ? { status: mt.status, policy: mt.policy, window: mt.window, has_more: mt.has_more } : {}),
            ...evidence,
            contextSegments: background,
            workspaceContext: context,
            ...(draftMode ? { pendingCards: candidates } : {}),
            analysisMode: "live",
          }, (durationMs) => { queueMs = durationMs; });
        } finally {
          run.latency.queueMs += queueMs;
          run.latency.workerMs += Math.max(0, now() - submittedAt - queueMs);
        }
        // This code means the worker rejected the local prompt before sending an inference request.
        if (result?.assistant_error_code !== "input_budget_exceeded") break;
        if (draftMode) run.draftContext.contextCuts += 1;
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
      if (Number.isSafeInteger(result.llm_input_tokens)) run.llmInputTokens = result.llm_input_tokens;
      run.technicalSuggestions = Array.isArray(result?.technical_suggestions)
        ? result.technical_suggestions : [];
      const changes = await serialize(s, async () => {
        const clockChanged = draftMode && mt.clockRevisionResets !== s.multiTrackSnapshot?.clockRevisionResets;
        const updates = draftMode && Array.isArray(result.draft_updates) ? result.draft_updates : [];
        const { changes: committed, rejected, stale } = clockChanged
          ? { changes: [], rejected: 0, stale: updates.length }
          : await commitDraftUpdates(s, run, context, consumed, candidates, updates);
        if (draftMode) {
          run.draftContext.candidatesSent = result.draft_context_stats?.candidates_sent ?? candidates.length;
          run.draftContext.contextCuts += result.draft_context_stats?.context_cuts ?? 0;
          run.draftContext.rejectedUpdates = rejected + (result.draft_context_stats?.updates_rejected ?? 0);
          run.draftContext.staleUpdates = stale;
          if (committed.length) run.result = "proposals";
        }
        const visible = committed.map(({ refs, ...change }) => change);
        for (const proposal of batch.proposals || []) {
          if (clockChanged || (draftMode && proposal.source_refs?.length
            && !hasCurrentEvidence(proposal.source_refs, s.segments))) continue;
          if (committed.some(({ card, refs }) => sameIntent(card.proposal, proposal)
            && refs.some(ref => proposal.source_refs?.some(source => source.segment_id === ref.segment_id)))) continue;
          if (draftMode && restatesPendingCorrection(candidates, proposal, consumed)) {
            run.draftContext.rejectedUpdates += 1;
            continue;
          }
          const change = await mergeDraft(s, withQuotes(proposal, s.segments), run, context, draftMode);
          if (change) visible.push(change);
        }
        if (draftMode && run.draftContext.rejectedUpdates && !run.questions.length) {
          run.questions = [context?.meeting?.output_language === "vi"
            ? "Bạn muốn sửa đề xuất nào và thay đổi chi tiết gì?"
            : "Which pending proposal should change, and what should change?"];
          if (!visible.length) run.result = "needs_clarification";
        }
        return visible;
      });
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
      if (changes.length) {
        run.proposalsSentAt = iso(now());
        emit(s.meetingId, "live:proposals", { meetingId: s.meetingId, runId: run.id, changes });
      }
      s.lastError = null;
    } catch (error) {
      run.status = "failed";
      run.error = String(error?.message || error).slice(0, 300);
      s.lastError = run.error;
      restore(consumed);
    } finally {
      annotateWindow(run, consumed);
      const finalized = [...consumed.values()].map(seg => seg.timings?.journal_write_at_ms).filter(Number.isFinite);
      if (finalized.length) {
        run.latency.lastAsrFinalAt = iso(Math.max(...finalized));
        if (run.spokenWindow && Number.isFinite(s.originMs)) {
          run.latency.lastSpeechEndAt = iso(s.originMs + run.spokenWindow.endMs);
          run.latency.approximateSpeechEnd = run.spokenWindow.approximate;
        }
      }
      run.finishedAt = iso(now());
      await store.saveRun(run).catch(() => {});
      s.inFlight = null;
      s.catchUp = run.status !== "failed" && consumed.size < pendingIds.size && s.pending.size > 0;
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
    if (s.isMultiTrack && (pendingContextEnabled || [...s.cards.values()].some(card => card.guardedApproval))) {
      await serialize(s, () => invalidateCards(s));
    }
    await s.writes;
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
    return serialize(s, async () => {
      const card = s.cards.get(cardId);
      if (!card) return { ok: false, message: "Proposal not found." };
      if (card.status === nextStatus) return { ok: true, card };
      const allowed = card.status === "pending" || (card.status === "dismissed" && nextStatus === "pending");
      if (!allowed) return { ok: false, message: "This proposal has already been handled." };
      const guarded = card.guardedApproval || (pendingContextEnabled && (s.isMultiTrack || mlConsumer?.isMultiTrack(meetingId)));
      const next = {
        ...card, ...extra, status: nextStatus,
        decidedBy: nextStatus === "pending" ? null : email,
        decidedAt: nextStatus === "pending" ? null : iso(now()),
        ...(guarded ? { version: card.version + 1, guardedApproval: true } : {}),
      };
      if (!await persistCard(s, next, card)) return { ok: false, message: "The proposal changed. Refresh and try again." };
      emit(meetingId, "live:proposal-status", { meetingId, card: next });
      return { ok: true, card: next };
    });
  }

  function approvalConflict(code, message) {
    return Object.assign(new Error(message), { code, status: 409 });
  }

  async function approve(meetingId, cardId, expectedVersion, email, apply, recordedMultiTrack = false) {
    const s = ensure(meetingId);
    await s.ready;
    const canPoll = mlConsumer?.isMultiTrack(meetingId);
    const initial = s.cards.get(cardId) || await store.loadCard?.(meetingId, cardId);
    let evidenceAvailable = true;
    if (canPoll && (pendingContextEnabled || initial?.guardedApproval)) {
      try {
        await mlConsumer.poll(meetingId);
      } catch {
        evidenceAvailable = false;
      }
    }
    return serialize(s, async () => {
      if (initial && !s.cards.has(cardId)) s.cards.set(cardId, initial);
      await invalidateCards(s);
      const card = s.cards.get(cardId);
      if (!card) throw approvalConflict("LIVE_CARD_CHANGED", "This proposal is no longer available. Refresh the meeting.");
      if (!(pendingContextEnabled && (s.isMultiTrack || recordedMultiTrack || canPoll)) && !card.guardedApproval) return apply();
      const finish = async ({ kind, id, start }) => {
        if (card.status === "applied") return;
        const next = {
          ...card, status: "applied", version: card.version + 1, guardedApproval: true,
          appliedKind: kind, appliedItemId: id, ...(start && { appliedStart: start }), decidedBy: email, decidedAt: iso(now()),
        };
        if (!await persistCard(s, next, card)) throw new Error("Unable to record the approval.");
        emit(meetingId, "live:proposal-status", { meetingId, card: next });
      };
      const existing = await verifyApplied(cardId);
      if (existing) {
        await finish(existing);
        return apply(undefined, existing);
      }
      const assertCurrent = () => {
        if (!evidenceAvailable || card.needsRecheck || changedEvidence(card.proposal.source_refs, s.segments, s.retracted).length
            || !hasCurrentEvidence(card.proposal.source_refs, s.segments)) {
          throw approvalConflict("LIVE_CARD_NEEDS_RECHECK", "The transcript evidence needs to be checked again before approval.");
        }
        if (card.status !== "pending" || card.version !== expectedVersion) {
          throw approvalConflict("LIVE_CARD_CHANGED", "This proposal changed. Refresh and review the latest version.");
        }
      };
      assertCurrent();
      const result = await apply(assertCurrent, undefined, card);
      await finish({ kind: result.body.kind, id: result.body.item.id, start: result.body.item.start });
      return result;
    });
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
    onTranscript, ingestMultiTrackSnapshot, setMlConsumer, snapshot, updateSettings, decide, approve, dispose,
    analyzeNow: (meetingId, email) => run(ensure(meetingId), "manual", email),
    getCard: (meetingId, cardId) => states.get(meetingId)?.cards.get(cardId) || null,
    _states: states,
  };
  mlConsumer?.setAnalyzer?.(api);
  return api;
}
