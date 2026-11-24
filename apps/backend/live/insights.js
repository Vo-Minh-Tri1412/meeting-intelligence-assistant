import { collectVoiceRequests } from "./voiceRequest.js";

const RECAP_INTERVAL_MS = 60_000;
const LATE_JOIN_MS = 120_000;
const RECAP_BATCH_CHARS = 12_000;
const RECENT_TURN_LIMIT = 24;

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
  const { projectId, ...visible } = advice;
  return visible;
}

function modelRecap(recap) {
  if (!recap) return null;
  return {
    topics: recap.topics.map(({ title, summary, sources }) => ({ title, summary, source_ids: sources.map(({ id }) => id) })),
    current_topic: recap.currentTopic,
  };
}

function resolveRecap(output, byId) {
  return {
    topics: output.topics.map((topic) => ({
      title: topic.title,
      summary: topic.summary,
      sources: [...new Set(topic.source_ids)].map((id) => byId.get(id)).filter(Boolean)
        .map(({ id, start_ms }) => ({ id, startMs: start_ms })),
    })).filter(({ sources }) => sources.length),
    currentTopic: output.current_topic,
  };
}

export function createMeetingInsights({
  store, readTranscript, isActive, isOpen, canPersist = async () => true, runJob, emit, loadContext, canReadProject,
  now = Date.now, recapIntervalMs = RECAP_INTERVAL_MS, tickMs = 1000,
  report = ({ mode, status, elapsedMs }) => console.info(`[meeting-insights] ${mode} ${status} ${elapsedMs}ms`),
}) {
  const rooms = new Map();
  let closed = false;

  function open(meetingId) {
    let room = rooms.get(meetingId);
    if (!room) {
      room = { meetingId, nextRecapAt: 0, microphones: new Map(), seen: new Set() };
      rooms.set(meetingId, room);
    }
    return room;
  }

  async function hydrate(room) {
    if (room.ready) return room.ready;
    room.ready = store.load(room.meetingId).then((saved) => {
      room.recap = saved?.recap ?? null;
      const advice = saved?.advice ?? null;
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

  async function updateRecap(room) {
    const { meetingId } = room;
    room.recapRunning = true;
    room.nextRecapAt = now() + recapIntervalMs;
    try {
      await hydrate(room);
      if (closed || !isActive(meetingId)) return;
      const source = readTranscript(meetingId);
      const { segments, partial } = source;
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
      for (const batch of recapBatches(changes)) {
        if (closed || !isOpen(meetingId)) return;
        const output = await infer("live_recap", { previousRecap: modelRecap(recap), segments: batch, partial });
        const knownSources = new Map(batch.map((segment) => [segment.id, segment]));
        for (const { sources } of recap?.topics || []) {
          for (const { id } of sources) if (byId.has(id)) knownSources.set(id, byId.get(id));
        }
        recap = resolveRecap(output, knownSources);
        if (output.topics.length && !recap.topics.length) throw Error("Recap evidence unavailable");
      }

      if (closed || !isOpen(meetingId)) return;
      const latest = new Map(readTranscript(meetingId).segments.map(({ id, revision }) => [id, revision]));
      const inputs = segments.map(({ id, revision }) => [id, revision]);
      if (inputs.some(([id, revision]) => latest.get(id) !== revision)) return;
      const saved = {
        topics: recap?.topics || [], currentTopic: recap?.currentTopic ?? null,
        version: (room.recap?.version ?? 0) + 1, inputs, partial,
        firstSpeechAt: source.firstSpeechAt,
        coveredThroughMs: source.coveredThroughMs,
        approximateTime: source.approximateTime,
      };
      if (!await canPersist(meetingId) || closed || !isOpen(meetingId)) return;
      await store.save(meetingId, "recap", saved);
      room.recap = saved;
      await emit(meetingId, "live:recap", { recap: publicRecap(saved) }).catch(() => {});
    } catch {
      // Retain the checkpoint and try again at the next interval.
    } finally {
      room.recapRunning = false;
    }
  }

  async function publishAdvice(room, advice) {
    if (closed || !isOpen(room.meetingId) || !await canPersist(room.meetingId)) return false;
    if (closed || !isOpen(room.meetingId)) return false;
    await store.save(room.meetingId, "advice", advice);
    room.advice = advice;
    await emit(room.meetingId, "live:project-advice", { advice: publicAdvice(advice) }, advice.projectId).catch(() => {});
    return true;
  }

  async function answer(room, request) {
    room.adviceRunning = true;
    let record;
    try {
      const frozen = request.question ? readTranscript(room.meetingId) : null;
      await hydrate(room);
      const recap = modelRecap(room.recap);
      record = {
        id: request.id, version: (room.advice?.version ?? 0) + 1,
        question: request.question, status: request.question ? "processing" : "needs_request",
      };
      if (!await publishAdvice(room, record)) return;
      if (!request.question || closed || !isOpen(room.meetingId)) return;

      const context = await loadContext(room.meetingId);
      const excluded = new Set(request.segmentIds);
      const output = await infer("project_advice", {
        question: request.question,
        recap,
        segments: frozen.segments.filter(({ id }) => !excluded.has(id)).slice(-RECENT_TURN_LIMIT),
        meeting: context.meeting,
        project: context.project,
      });
      await publishAdvice(room, {
        ...record, version: record.version + 1, status: output.kind,
        answer: output.answer, directions: output.directions, projectId: context.projectId,
      });
    } catch {
      if (record) {
        await publishAdvice(room, { ...record, version: record.version + 1, status: "failed" }).catch(() => {});
      }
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
      if (room.seen.has(request.id)) continue;
      room.seen.add(request.id);
      if (room.seen.size > 64) room.seen.delete(room.seen.values().next().value);
      if (!room.adviceRunning) void answer(room, request);
    }
  }

  function tick() {
    for (const [meetingId, room] of rooms) {
      if (!isActive(meetingId)) {
        room.microphones.clear();
        if (!room.recapRunning && !room.adviceRunning) rooms.delete(meetingId);
      } else if (!room.recapRunning && now() >= room.nextRecapAt) {
        void updateRecap(room);
      }
    }
  }

  const timer = setInterval(tick, tickMs);
  timer.unref?.();
  return {
    open, onCommitted, tick,
    async snapshot(meetingId, email) {
      const room = open(meetingId);
      await hydrate(room);
      const advice = room.advice;
      const allowed = !advice?.projectId || await canReadProject(advice.projectId, email).catch(() => false);
      return {
        enabled: true, recap: publicRecap(room.recap), advice: allowed ? publicAdvice(advice) : null,
        adviceVersion: advice?.version ?? 0,
        lateJoin: Boolean(room.recap?.firstSpeechAt != null && now() - room.recap.firstSpeechAt >= LATE_JOIN_MS),
      };
    },
    close() { closed = true; clearInterval(timer); rooms.clear(); },
  };
}
