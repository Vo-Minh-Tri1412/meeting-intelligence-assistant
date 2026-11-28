import { collectVoiceRequests } from "./voiceRequest.js";
import { resolveVisual, workspaceVisuals } from "./visuals.js";
import { foldDocumentText, mentionsProjectDocument } from "../projects/documentQuery.js";

const REACTION_INTERVAL_MS = 45_000;
const RECAP_INTERVAL_MS = 60_000;
const LATE_JOIN_MS = 120_000;
const RECAP_BATCH_CHARS = 12_000;
const RECENT_TURN_LIMIT = 24;
const FOLLOW_UP_MS = 2 * 60_000;
const ADVICE_HISTORY_LIMIT = 256;
const ADVICE_RESTART_ATTEMPTS = 2;
export const FINAL_RECAP_POLICY_VERSION = 5;

function* recapBatches(segments) {
  let batch = [];
  let size = 0;
  for (const segment of segments) {
    const length = JSON.stringify(segment).length;
    if (batch.length && size + length > RECAP_BATCH_CHARS) {
      yield batch;
      batch = [];
      size = 0;
    }
    batch.push(segment);
    size += length;
  }
  if (batch.length) yield batch;
}

function publicRecap(recap) {
  if (!recap) return null;
  const { inputs, ...visible } = recap;
  return visible;
}

function publicAdvice(advice) {
  if (!advice) return null;
  const { projectId, audience, ...visible } = advice;
  return visible;
}

function modelRecap(recap) {
  if (!recap) return null;
  return {
    topics: recap.topics.map(({ title, summary, sources }) => ({ title, summary, source_ids: sources.map(({ id }) => id) })),
    current_topic: recap.currentTopic,
    completed_agenda: (recap.agendaProgress || []).map(({ itemId, sourceIds }) => ({ item_id: itemId, source_ids: sourceIds })),
  };
}

function resolveRecap(output, byId, agenda, newSegments) {
  const allowed = new Set(agenda.map(({ id }) => id));
  const agendaProgress = (output.completed_agenda || []).flatMap(({ item_id, source_ids }) => {
    const sourceIds = [...new Set(source_ids)].filter((id) => byId.has(id));
    return allowed.has(item_id) && sourceIds.length ? [{ itemId: item_id, sourceIds }] : [];
  });
  return {
    topics: output.topics.map((topic) => ({
      title: topic.title,
      summary: topic.summary,
      sources: [...new Set(topic.source_ids)].map((id) => byId.get(id)).filter(Boolean)
        .map(({ id, start_ms }) => ({ id, startMs: start_ms })),
    })).filter(({ sources }) => sources.length),
    currentTopic: output.current_topic,
    agendaProgress,
    coaching: output.coaching?.text && newSegments.some(({ id }) => id === output.coaching.source_id)
      ? { text: output.coaching.text, sourceId: output.coaching.source_id } : null,
  };
}

export function createMeetingInsights({
  store, readTranscript, isActive, isOpen, canPersist = async () => true, runJob, emit, loadContext, canReadProject,
  readFinalTranscript,
  searchDocuments = () => [],
  now = Date.now, recapIntervalMs = RECAP_INTERVAL_MS, tickMs = 1000,
  report = ({ mode, status, elapsedMs }) => console.info(`[meeting-insights] ${mode} ${status} ${elapsedMs}ms`),
}) {
  const rooms = new Map();
  const finalRecapsRunning = new Set();
  let closed = false;

  function open(meetingId) {
    let room = rooms.get(meetingId);
    if (!room) {
      room = { meetingId, nextRecapAt: 0, microphones: new Map(), inbox: new Map() };
      rooms.set(meetingId, room);
    }
    return room;
  }

  async function hydrate(room) {
    if (room.ready) return room.ready;
    room.ready = store.load(room.meetingId).then((saved) => {
      room.recap = saved?.recap ?? null;
      const advice = saved?.advice ?? null;
      room.adviceQueue = saved?.adviceQueue ?? { pending: [], completed: [] };
      room.advice = advice?.status === "processing"
        ? { ...advice, version: advice.version + 1, status: "interrupted" }
        : advice;
    }).catch((error) => {
      room.ready = null;
      throw error;
    });
    return room.ready;
  }

  async function infer(mode, context) {
    const started = now();
    let status = "failed";
    try {
      const response = await runJob({ analysisMode: mode, ...context });
      if (response?.status !== "completed" || !response.output) throw Error("Insight unavailable");
      status = "completed";
      return response.output;
    } finally {
      report({ mode, status, elapsedMs: now() - started });
    }
  }

  async function recapWorkspace(meetingId) {
    const context = await loadContext(meetingId).catch(() => null);
    return context?.workspace ? { ...context.workspace, project: context.project } : undefined;
  }

  async function updateRecap(room) {
    const { meetingId } = room;
    room.recapRunning = true;
    room.nextRecapAt = now() + recapIntervalMs;
    try {
      await hydrate(room);
      if (closed || !isActive(meetingId)) return;
      const source = readTranscript(meetingId);
      const { segments, partial } = source;
      const agenda = source.agenda || [];
      if (!segments.length && !room.recap) {
        room.nextRecapAt = now() + tickMs;
        return;
      }
      const previousInputs = new Map(room.recap?.inputs || []);
      const byId = new Map(segments.map((segment) => [segment.id, segment]));
      const needsRebuild = [...previousInputs].some(([id, revision]) => byId.get(id)?.revision !== revision);
      const changes = needsRebuild ? segments : segments.filter(({ id }) => !previousInputs.has(id));
      const coverageChanged = room.recap && (room.recap.partial !== partial
        || room.recap.approximateTime !== source.approximateTime);
      if (!changes.length && !needsRebuild && !coverageChanged) return;

      let recap = needsRebuild ? null : room.recap;
      let reaction;
      const workspace_context = changes.length ? await recapWorkspace(meetingId) : undefined;
      for (const batch of recapBatches(changes)) {
        if (closed || !isOpen(meetingId)) return;
        const output = await infer("live_recap", {
          previousRecap: modelRecap(recap), segments: batch, partial, outputLanguage: source.outputLanguage, agenda, workspace_context,
        });
        const knownSources = new Map(batch.map((segment) => [segment.id, segment]));
        for (const { sources } of recap?.topics || []) {
          for (const { id } of sources) if (byId.has(id)) knownSources.set(id, byId.get(id));
        }
        for (const { sourceIds } of recap?.agendaProgress || []) {
          for (const id of sourceIds) if (byId.has(id)) knownSources.set(id, byId.get(id));
        }
        recap = resolveRecap(output, knownSources, agenda, batch);
        const cue = output.reaction;
        const cueSegment = batch.find(({ id }) => id === cue?.source_id);
        if (!needsRebuild && cueSegment && ["idea", "applause", "celebrate"].includes(cue.icon)) {
          reaction = { cue, source: cueSegment };
        }
        if (output.topics.length && !recap.topics.length) throw Error("Recap evidence unavailable");
      }

      if (closed || !isOpen(meetingId)) return;
      const latest = new Map(readTranscript(meetingId).segments.map(({ id, revision }) => [id, revision]));
      const inputs = segments.map(({ id, revision }) => [id, revision]);
      if (inputs.some(([id, revision]) => latest.get(id) !== revision)) return;
      const saved = {
        topics: recap?.topics || [], currentTopic: recap?.currentTopic ?? null, agendaProgress: recap?.agendaProgress ?? [],
        coaching: recap?.coaching ?? null,
        version: (room.recap?.version ?? 0) + 1, inputs, partial,
        firstSpeechAt: source.firstSpeechAt,
        coveredThroughMs: source.coveredThroughMs,
        approximateTime: source.approximateTime,
      };
      if (!await canPersist(meetingId) || closed || !isOpen(meetingId)) return;
      await store.save(meetingId, "recap", saved);
      room.recap = saved;
      if (reaction) {
        const { cue, source } = reaction;
        const time = now();
        const spoken = Date.parse(source.utterance_at);
        const end = spoken + Math.max(0, source.end_ms - source.start_ms);
        if (time >= (room.nextReactionAt ?? 0) && time - end >= 0 && time - end <= REACTION_INTERVAL_MS
          && room.lastReactionSource !== source.id && isActive(meetingId)) {
          room.nextReactionAt = time + REACTION_INTERVAL_MS;
          room.lastReactionSource = source.id;
          void emit(meetingId, "live:reaction", { reaction: { id: source.id, icon: cue.icon, at: time } }).catch(() => {});
        }
      }
      await emit(meetingId, "live:recap", { recap: publicRecap(saved) }).catch(() => {});
    } catch {
      // Retain the checkpoint and try again at the next interval.
    } finally {
      room.recapRunning = false;
    }
  }

  async function reviewFinalTranscript(meetingId, jobId) {
    const source = await readFinalTranscript(meetingId, jobId);
    if (!source?.segments.length) return { status: "unavailable" };

    const { segments, partial, outputLanguage, agenda = [] } = source;
    const evidence = new Map();
    let recap = null;
    const workspace_context = await recapWorkspace(meetingId);
    for (const batch of recapBatches(segments)) {
      if (closed) return null;
      const output = await infer("final_recap", {
        previousRecap: modelRecap(recap), segments: batch, partial, outputLanguage, agenda, workspace_context,
      });
      for (const segment of batch) evidence.set(segment.id, segment);
      const reviewed = resolveRecap(output, evidence, agenda, batch);
      if ((output.topics.length || recap?.topics.length) && !reviewed.topics.length) {
        throw new Error("Final recap evidence unavailable");
      }
      recap = reviewed;
    }
    return { status: "completed", recap: { topics: recap.topics, agendaProgress: recap.agendaProgress, partial } };
  }

  async function finalizeRecap(meetingId, jobId) {
    if (closed || !readFinalTranscript || finalRecapsRunning.has(meetingId)) return;
    finalRecapsRunning.add(meetingId);
    try {
      if (!await canPersist(meetingId) || closed) return;
      const saved = await store.load(meetingId);
      if (saved?.finalRecap?.jobId === jobId && saved.finalRecap.policyVersion === FINAL_RECAP_POLICY_VERSION) return;
      const review = await reviewFinalTranscript(meetingId, jobId)
        .catch(() => ({ status: "failed" }));
      if (review && !closed && await canPersist(meetingId) && !closed) {
        await store.save(meetingId, "finalRecap", { jobId, policyVersion: FINAL_RECAP_POLICY_VERSION, ...review });
      }
    } catch { /* A later request can recover when storage is available. */ }
    finally {
      finalRecapsRunning.delete(meetingId);
    }
  }

  async function publishAdvice(room, advice) {
    if (closed || !isOpen(room.meetingId) || !await canPersist(room.meetingId)) return false;
    if (closed || !isOpen(room.meetingId)) return false;
    await store.save(room.meetingId, "advice", advice);
    room.advice = advice;
    await emit(room.meetingId, "live:project-advice", { advice: publicAdvice(advice) }, advice.projectId, advice.audience)
      .catch(() => {});
    return true;
  }

  async function answer(room, request) {
    let record;
    try {
      const frozen = request.question ? readTranscript(room.meetingId) : null;
      const previous = room.advice;
      const requestIds = new Set(request.segmentIds);
      const turn = frozen?.segments.filter(({ id }) => requestIds.has(id)) ?? [];
      const utterance = turn[0];
      const turnEndMs = turn.at(-1)?.end_ms;
      const recap = Number.isFinite(turnEndMs) && room.recap?.coveredThroughMs > turnEndMs
        ? null : modelRecap(room.recap);
      record = {
        receivedAt: new Date(now()).toISOString(),
        ...(Number.isFinite(utterance?.start_ms) ? { spokenMs: utterance.start_ms,
          approximate: frozen.approximateTime } : {}),
        id: request.id, version: (room.advice?.version ?? 0) + 1,
        question: request.question, status: request.question ? "processing" : "needs_request",
      };
      if (!await publishAdvice(room, record)) return;
      if (!request.question || closed || !isOpen(room.meetingId)) return;

      const context = await loadContext(room.meetingId);
      const audience = { projectId: context.projectId, audience: context.audience };
      const wantsDocuments = mentionsProjectDocument(request.question);
      const evidence = wantsDocuments && context.projectId
        ? await searchDocuments(context.projectId, request.question)
        : [];
      const insufficient = () => publishAdvice(room, {
        ...record, ...audience, version: record.version + 1, status: "clarification",
        answer: frozen.outputLanguage === "en"
          ? "Which file or section should I look at?"
          : "Bạn muốn mình xem tệp hay mục nào?",
        directions: [],
      });
      if (wantsDocuments && !evidence.length) return await insufficient();

      const age = now() - Date.parse(previous?.receivedAt);
      const previousExchange = previous?.answer && previous.projectId === context.projectId
        && !previous.citations?.length && previous.id?.split(":")[0] === request.id.split(":")[0]
        && (!previous.audience || audience.audience?.every((member) => previous.audience.includes(member)))
        && age >= 0 && age <= FOLLOW_UP_MS
        ? { question: previous.question, answer: previous.answer } : undefined;
      const segments = frozen.segments.filter(({ id, start_ms }) =>
        !requestIds.has(id) && (!Number.isFinite(turnEndMs) || start_ms < turnEndMs)
      ).slice(-RECENT_TURN_LIMIT);
      const wantsVisual = /\b(?:bieu do|do thi|so do|dong thoi gian|tien do|timeline|chart|diagram|plot)\b/u
        .test(foldDocumentText(request.question));
      const datasets = wantsVisual ? workspaceVisuals(context.workspace, now()) : {};
      const output = await infer("project_advice", {
        ...(wantsVisual && { chartOptions: datasets }),
        question: request.question,
        requestTime: utterance?.utterance_at || record.receivedAt,
        previousExchange,
        recap,
        segments,
        meeting: context.meeting,
        project: context.project,
        workspace: context.workspace,
        outputLanguage: frozen.outputLanguage,
        partial: frozen.partial,
        ...(wantsDocuments ? {
          documentEvidence: evidence.map(({ chunkId, name, kind, start, end, text }) => ({
            id: chunkId, name, kind, start, end, text,
          })),
        } : {}),
      });
      let citations;
      if (wantsDocuments && output.kind === "answer") {
        const byId = new Map(evidence.map((source) => [source.chunkId, source]));
        const ids = Array.isArray(output.source_ids) ? [...new Set(output.source_ids)] : [];
        if (!ids.length || ids.some((id) => !byId.has(id))) return await insufficient();
        citations = ids.map((id) => {
          const { documentId, name, kind, start, end } = byId.get(id);
          return { id, documentId, name, kind, start, end, projectId: context.projectId };
        });
      }
      const visual = output.kind === "answer" ? resolveVisual(output, datasets, evidence, request.question) : null;
      const supportedVisual = visual?.source === "Document sources"
        && !visual.points.every(({ sourceId }) => citations?.some(({ id }) => id === sourceId)) ? null : visual;
      const invalidChart = output.chart && !supportedVisual;
      await publishAdvice(room, {
        ...record, ...audience, version: record.version + 1, status: invalidChart ? "clarification" : output.kind,
        answer: invalidChart ? (frozen.outputLanguage === "en"
          ? "Which figures should I plot? You can point me to a table in the project documents."
          : "Bạn muốn mình vẽ số liệu nào? Bạn có thể chỉ cho mình bảng số liệu trong tài liệu dự án.") : output.answer,
        ...(output.view === "calendar" || (output.view === "documents" && context.projectId)
          ? { view: output.view } : {}),
        ...(supportedVisual && { visual: supportedVisual }),
        directions: invalidChart || (wantsDocuments && output.kind === "clarification") ? [] : output.directions,
        ...(citations ? { citations } : {}),
      });
    } catch (error) {
      if (error.status === 503 && record) return;
      if (record) {
        await publishAdvice(room, { ...record, version: record.version + 1, status: "failed" }).catch(() => {});
      }
    }
  }

  async function persistInbox(room) {
    await hydrate(room);
    const queued = new Set([
      ...room.adviceQueue.completed, ...room.adviceQueue.pending.map(({ id }) => id),
    ]);
    const received = [...room.inbox.values()];
    const added = received.filter(({ id }) => !queued.has(id));
    if (added.length && !closed && await canPersist(room.meetingId) && isOpen(room.meetingId)) {
      const queue = { ...room.adviceQueue, pending: [...room.adviceQueue.pending, ...added] };
      await store.save(room.meetingId, "adviceQueue", queue);
      room.adviceQueue = queue;
    }
    for (const { id } of received) room.inbox.delete(id);
  }

  function changeQueue(room, update) {
    // Serialize the queue writes while letting new submissions persist during inference.
    const next = (room.queueWrite ?? Promise.resolve()).then(update);
    room.queueWrite = next.catch(() => {});
    return next;
  }

  async function drainAdvice(room) {
    if (room.adviceRunning || closed || !isActive(room.meetingId)) return;
    room.adviceRunning = true;
    try {
      await changeQueue(room, () => persistInbox(room));
      while (!closed && isActive(room.meetingId) && room.adviceQueue.pending.length) {
        const [request] = room.adviceQueue.pending;
        const alreadyAnswered = room.advice?.id === request.id
          && !["processing", "interrupted"].includes(room.advice.status);
        if (!alreadyAnswered) {
          const attempts = (request.attempts ?? 0) + 1;
          if (attempts <= ADVICE_RESTART_ATTEMPTS) {
            await changeQueue(room, async () => {
              const queue = { ...room.adviceQueue, pending: [{ ...request, attempts }, ...room.adviceQueue.pending.slice(1)] };
              await store.save(room.meetingId, "adviceQueue", queue);
              room.adviceQueue = queue;
            });
            await answer(room, request);
          } else {
            await publishAdvice(room, {
              id: request.id, question: request.question, status: "failed", version: (room.advice?.version ?? 0) + 1,
            });
          }
        }
        if (closed || !isOpen(room.meetingId)) break;
        // Keep the request pending if writing the visible result failed.
        if (room.advice?.id !== request.id || ["processing", "interrupted"].includes(room.advice.status)) break;
        await changeQueue(room, async () => {
          const queue = {
            pending: room.adviceQueue.pending.slice(1),
            completed: [...room.adviceQueue.completed, request.id].slice(-ADVICE_HISTORY_LIMIT),
          };
          await store.save(room.meetingId, "adviceQueue", queue);
          room.adviceQueue = queue;
        });
      }
    } catch {
      // Leave unsaved submissions in the inbox and retry on the next tick.
    } finally {
      room.adviceRunning = false;
    }
  }

  function onCommitted(meetingId, update) {
    if (closed || !isActive(meetingId)) return;
    const room = open(meetingId);
    const { track_id: trackId } = update.track;
    const { current, requests } = collectVoiceRequests(room.microphones.get(trackId), update);
    if (current) room.microphones.set(trackId, current);
    else room.microphones.delete(trackId);
    for (const request of requests) {
      room.inbox.set(request.id, request);
    }
    if (requests.length) {
      void changeQueue(room, () => persistInbox(room)).then(() => drainAdvice(room)).catch(() => {});
    }
  }

  function tick() {
    for (const [meetingId, room] of rooms) {
      if (!isActive(meetingId)) {
        room.microphones.clear();
        if (!room.recapRunning && !room.adviceRunning && !room.inbox.size) rooms.delete(meetingId);
      } else {
        if (room.inbox.size || !room.adviceQueue || room.adviceQueue.pending.length) void drainAdvice(room);
        if (!room.recapRunning && now() >= room.nextRecapAt) void updateRecap(room);
      }
    }
  }

  const timer = setInterval(tick, tickMs);
  timer.unref?.();
  return {
    open, onCommitted, tick, finalizeRecap,
    async snapshot(meetingId, email) {
      const room = open(meetingId);
      await hydrate(room);
      const advice = room.advice;
      const allowed = (!advice?.audience || advice.audience.includes(email))
        && (!advice?.projectId || await canReadProject(advice.projectId, email).catch(() => false));
      return {
        enabled: true, recap: publicRecap(room.recap), advice: allowed ? publicAdvice(advice) : null,
        adviceVersion: advice?.version ?? 0,
        lateJoin: Boolean(room.recap?.firstSpeechAt != null && now() - room.recap.firstSpeechAt >= LATE_JOIN_MS),
      };
    },
    close() { closed = true; clearInterval(timer); rooms.clear(); },
  };
}
