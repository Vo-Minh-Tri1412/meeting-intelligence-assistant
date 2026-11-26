import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as yieldLoop, setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import express from '../../apps/backend/node_modules/express/index.js';
import { Server } from '../../apps/backend/node_modules/socket.io/wrapper.mjs';
import { io as connect } from '../../apps/frontend/node_modules/socket.io-client/build/esm/index.js';
import { MultiTrackCapture, request } from '../../apps/frontend/src/hooks/multiTrackCapture.js';
import { installMultiTrack } from '../../apps/backend/multitrack/service.js';
import { CaptureStore } from '../../apps/backend/multitrack/store.js';
import { registerLiveHandlers } from '../../apps/backend/live/socketHandlers.js';

const [sourceDir, outputDir, durationArg = '7500', speedArg = '20', inflightArg = '8',
  packetArg = '100', maxBacklogArg = '0', chunkAckArg = '2000'] = process.argv.slice(2);
const duration = Number(durationArg), speed = Number(speedArg), inflight = Number(inflightArg);
const packetMs = Number(packetArg), backlogLimit = Number(maxBacklogArg);
const chunkAckMs = Number(chunkAckArg);
const rate = 48000, frames = rate * packetMs / 1000, creditFloor = 16 - inflight;
assert.ok(sourceDir && outputDir && Number.isSafeInteger(duration) && duration >= 45 &&
  Number.isFinite(speed) && speed >= 1 && Number.isInteger(inflight) && inflight >= 1 && inflight <= 16 &&
  [100, 1000].includes(packetMs) && Number.isFinite(backlogLimit) && backlogLimit >= 0 &&
  Number.isInteger(chunkAckMs) && chunkAckMs >= 2000 && chunkAckMs <= 30000,
  'Use: node s02_solo_soak.mjs <recorded capture dir> <new evidence dir> <seconds> <speed> <inflight> <packet-ms> <max-backlog-s> <ack-ms>');
const root = fileURLToPath(new URL('../../', import.meta.url));
const id = randomUUID(), email = 'solo-soak@local.test', output = path.resolve(outputDir);
const startedAt = Date.now();
fs.mkdirSync(output);
const evidence = { meeting: id, startedAt, duration, speed, inflight, packetMs, backlogLimit, chunkAckMs,
  status: 'PREPARING', checkpoints: [], recaps: [], inference: [] };
function checkpoint() {
  const temporary = path.join(output, 'result.tmp');
  const fd = fs.openSync(temporary, 'w');
  try { fs.writeFileSync(fd, JSON.stringify(evidence, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, path.join(output, 'result.json'));
}
checkpoint();
const sourceState = JSON.parse(fs.readFileSync(path.join(sourceDir, 'state.json'), 'utf8'));
const original = sourceState.tracks[0];
assert.equal(original.sample_rate, rate);
assert.equal(original.channels, 1);
const trackPath = path.resolve(sourceDir, original.track_id);
const sourceIndex = new DatabaseSync(path.join(trackPath, 'source.sqlite'), { readOnly: true });
const pcm = Buffer.alloc(original.final_sample * 4);
const extents = new Map();
let cursor = 0;
for (const chunk of sourceIndex.prepare('SELECT * FROM chunks ORDER BY sequence').iterate()) {
  assert.equal(chunk.first_sample, cursor);
  if (!extents.has(chunk.segment)) extents.set(chunk.segment, fs.readFileSync(path.join(trackPath, chunk.segment)));
  const bytes = extents.get(chunk.segment).subarray(chunk.offset, chunk.offset + chunk.byte_count);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), chunk.sha256);
  bytes.copy(pcm, cursor * 4);
  cursor += chunk.sample_count;
}
sourceIndex.close();
extents.clear();
assert.equal(cursor, original.final_sample);
const examples = duration >= 600 ? [[20, 50], [156, 187], [198, 218]] : [[20, 50]];
assert.ok(examples.every(([, end]) => end * rate <= cursor));
const stepSeconds = duration >= 600 ? (speed === 1 ? 120 : 600) : duration;
const scheduled = [];
for (let at = 0, i = 0; at < duration; at += stepSeconds, i++) {
  const [from, to] = examples[i % examples.length];
  scheduled.push({ at, from, to: Math.min(to, from + duration - at) });
}
if (duration >= 7440) scheduled.push({ at: duration - 110, from: 156, to: 187 });
scheduled.sort((a, b) => a.at - b.at);
evidence.schedule = scheduled;
evidence.fixture_sha256 = createHash('sha256').update(pcm).digest('hex');

Object.assign(process.env, {
  MULTITRACK_PRIMARY_ENABLED: 'true',
  MULTITRACK_S01_PREWARM: 'false',
  MULTITRACK_S02_SOLO_PRIMARY: 'true',
  MULTITRACK_S02_SOLO_ONLY: 'true',
  MULTITRACK_S02_SHADOW_ENABLED: 'true',
  MULTITRACK_S02_SHADOW_MAX_SECONDS: '10',
});
const app = express(), server = app.listen(0, '127.0.0.1'), io = new Server(server);
const capture = new CaptureStore(path.join(output, 'capture'), {
  maxMeetingBytes: 20 * 1024 ** 3, maxTotalBytes: 48 * 1024 ** 3,
});
const trace = fs.createWriteStream(path.join(output, 'ack-trace.jsonl'), { flags: 'wx' });
let traceError;
trace.on('error', error => { traceError = error; });
const stageValues = new Map(), retryOutcomes = {};
function traceRow(row) {
  trace.write(JSON.stringify({ at_ms: Date.now(), ...row }) + '\n');
  for (const [key, value] of Object.entries(row)) {
    if (!(key.endsWith('_ms') || key === 'queue_depth') || !Number.isFinite(value)) continue;
    const name = row.stage + '.' + key;
    if (!stageValues.has(name)) stageValues.set(name, []);
    stageValues.get(name).push(value);
  }
  if (row.stage === 'capture_retry') retryOutcomes[row.outcome] = (retryOutcomes[row.outcome] ?? 0) + 1;
}
capture.observe = (row) => { if (row.stage.startsWith('capture')) traceRow(row); };
const eventLoop = monitorEventLoopDelay({ resolution: 20 });
eventLoop.enable();
function sampleEventLoop() {
  if (eventLoop.count) traceRow({ stage: 'event_loop', mean_ms: eventLoop.mean / 1e6,
    p99_ms: eventLoop.percentile(99) / 1e6, max_ms: eventLoop.max / 1e6 });
  eventLoop.reset();
}
const eventLoopTimer = setInterval(sampleEventLoop, 5000);
eventLoopTimer.unref();
const meeting = { meetId: id, captureMode: 'MULTITRACK', owner: { emailId: email }, participants: [email],
  mediaTransport: 'daily', primaryStreaming: true, micCapacity: 1 };
const getMeeting = async (key) => key === id ? meeting : null;
const savedInsight = path.join(output, 'insight.json');
const readInsight = () => fs.existsSync(savedInsight) ? JSON.parse(fs.readFileSync(savedInsight, 'utf8')) : null;
let committedSamples = 0, flushedAt;
const now = () => startedAt + committedSamples / rate * 1000 +
  (flushedAt == null ? 0 : (performance.now() - flushedAt) * speed);
app.use((req, _, next) => { req.session = { user: { emailId: email } }; next(); });
io.use((socket, next) => { socket.request.session = { user: { emailId: email } }; next(); });

async function runLocalRecap(payload) {
  assert.equal(payload.analysisMode, 'live_recap');
  assert.ok(payload.segments.length && payload.segments.every(({ id, text }) => id && text.trim()));
  const began = performance.now();
  const ids = [...new Set([
    ...payload.segments.map(({ id }) => id),
    ...(payload.previousRecap?.topics ?? []).flatMap(t => t.source_ids),
  ])];
  const alias = id => 's' + (ids.indexOf(id) + 1);
  const modelInput = {
    previous: (payload.previousRecap?.topics ?? []).map(({ title, summary, source_ids }) =>
      ({ title, summary, sources: source_ids.map(alias) })),
    new: payload.segments.map(({ id, text }) => ({ id: alias(id), text })),
  };
  try {
    const response = await fetch('http://127.0.0.1:11434/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({
        model: 'qwen3:4b-instruct', stream: false, think: false,
        options: { temperature: 0, num_ctx: 4096, num_predict: 180, num_thread: 2 },
        format: { type: 'object', required: ['topics', 'current_topic'], properties: {
          topics: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'object',
            required: ['title', 'summary', 'source_ids'], properties: { title: { type: 'string' },
              summary: { type: 'string' }, source_ids: { type: 'array', minItems: 1, items: { type: 'string' } } } } },
          current_topic: { type: 'string' },
        } },
        messages: [
          { role: 'system', content: 'Viết một chủ đề và một câu tóm tắt tiếng Việt, tối đa 24 từ. Nêu một ý mới. Chép nguyên ID nguồn s1, s2... từ mục new hoặc previous. Trả JSON.' },
          { role: 'user', content: JSON.stringify(modelInput) },
        ],
      }),
    });
    assert.ok(response.ok, `Ollama HTTP ${response.status}`);
    const result = await response.json();
    const parsed = JSON.parse(result.message.content);
    for (const topic of parsed.topics) topic.source_ids = topic.source_ids.map(value => {
      const match = /^s(\d+)$/.exec(value);
      return match ? ids[Number(match[1]) - 1] : null;
    }).filter(Boolean);
    evidence.inference.push({ mode: payload.analysisMode, segmentIds: payload.segments.map(s => s.id), wall_ms: performance.now() - began,
      input_tokens: result.prompt_eval_count, output_tokens: result.eval_count });
    return { status: 'completed', output: parsed };
  } catch (error) {
    (evidence.inferenceErrors ??= []).push({ message: error.message, wall_ms: performance.now() - began });
    checkpoint();
    throw error;
  }
}
const pilot = installMultiTrack(app, io, {
  enabled: true, liveDemoEnabled: false, root, store: capture, getMeeting, serverMicCapacity: 1,
  jobs: { enqueue() {} }, // Post-meeting Batch is outside this live benchmark.
  meetingInsights: {
    store: {
      async load() { return readInsight(); },
      async save(_, key, value) {
        fs.writeFileSync(savedInsight + '.tmp', JSON.stringify({ ...readInsight(), [key]: value }));
        fs.renameSync(savedInsight + '.tmp', savedInsight);
      },
    },
    now, tickMs: 1000, runJob: runLocalRecap,
    loadContext: async () => ({}), canReadProject: async () => false,
    report: (result) => { (evidence.insightRuns ??= []).push(result); checkpoint(); },
  },
});
io.on('connection', (socket) => {
  pilot.register(socket);
  registerLiveHandlers(socket, {}, { loadMeeting: getMeeting, insights: pilot.insights });
});
if (!server.listening) await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const socket = connect(origin, { transports: ['websocket'], reconnection: false });
const acks = [], polls = [], clock = { currentFrame: 0, currentTime: 0 };
let track, worklet, controller, maxBacklog = 0, creditMin = 16, creditFrames = 0, delays = 0, pressureWaitMs = 0;
let backlogWaits = 0, lastBacklog = 0;
let captureStarted = false, generated = 0, finishedCaptureMs = 0;
const workletErrors = [];
const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return {};
  return { n: sorted.length, p50: sorted[Math.ceil(.50 * sorted.length) - 1],
    p95: sorted[Math.ceil(.95 * sorted.length) - 1], p99: sorted[Math.ceil(.99 * sorted.length) - 1], max: sorted.at(-1) };
};
const summarizedTrace = () => Object.fromEntries([...stageValues].map(([key, values]) => [key, stats(values)]));
const observe = () => {
  creditMin = Math.min(creditMin, worklet.credits);
  maxBacklog = Math.max(maxBacklog, worklet.backlog.length);
};
let observePoll;
const snapshotUrl = `${origin}/pilot/${id}/s02-shadow`;
async function readProgress() {
  const response = await fetch(snapshotUrl, { signal: AbortSignal.timeout(10000) });
  assert.ok(response.ok);
  const result = await response.json();
  return { ...result.progress.find(row => row.track_id === track.track_id),
    readyDepth: result.queue_depth, visibleFinals: result.segments.filter(row => row.text.trim()).length };
}
function saveProgress(progress) {
  evidence.checkpoints.push({ simulation_s: committedSamples / rate, generated_s: generated / rate, ack_count: acks.length,
    credits_min: creditMin, credits_returned: creditFrames, max_worklet_backlog: maxBacklog,
    backlog_s: progress?.backlog_s ?? null, recap_versions: evidence.recaps.length, wall_ms: Date.now() - startedAt,
    retries: { ...retryOutcomes } });
  checkpoint();
}
let lastReport = 0;
let pendingPoll;
try {
  await once(socket, 'connect', { signal: AbortSignal.timeout(5000) });
  socket.on('live:recap', ({ recap }) => {
    evidence.recaps.push({ simulation_s: committedSamples / rate, version: recap.version, covered_through_ms: recap.coveredThroughMs,
      topics: recap.topics.map(t => ({ title: t.title, summary: t.summary, sourceIds: t.sources.map(s => s.id) })) });
    checkpoint();
  });
  const join = await request(socket, 'pilot:join', { meeting_id: id, daily_media: true });
  assert.equal(join.status.s02_only, true);
  assert.equal(join.media_transport, 'daily');
  assert.deepEqual((await pilot.mlConsumer.poll(id)).segments, []);
  const grant = await request(socket, 'pilot:open-mic', { meeting_id: id });
  assert.equal(grant.approved, true);

  // Use the actual browser capture controller and the actual worklet in a VM audio graph.
  // The socket only returns a credit after the service has committed PCM and acknowledged it.
  let Worklet;
  const towardController = { onmessage: null, postMessage(data) {
    if (data.type === 'error') workletErrors.push(data.message);
    queueMicrotask(() => towardController.onmessage?.({ data }));
  } };
  const audioGraph = {
    ...clock, sampleRate: rate, Float32Array, Number,
    AudioWorkletProcessor: class { constructor() { this.port = towardController; } },
    registerProcessor: (_, cls) => { Worklet = cls; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'apps/frontend/public/audio/multitrack-capture-worklet.js'), 'utf8'), audioGraph);
  // The real controller is exercised with a thin AudioContext adapter that exposes the VM worklet.
  const environment = {
    performance,
    miaCaptureProfile(step) {
      acks.push(step.ack_rtt_ms);
      committedSamples += frames;
      traceRow({ stage: 'client_ack', ...step });
    },
    AudioContext: class {
      sampleRate = rate;
      destination = {};
      audioWorklet = { addModule: async () => {} };
      get currentTime() { return audioGraph.currentTime; }
      get state() { return 'running'; }
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    },
    AudioWorkletNode: class {
      constructor(_context, _name, options) {
        worklet = new Worklet(options);
        // The lab can batch one second per ACK. The browser keeps its normal 100 ms size.
        if (packetMs === 1000) {
          worklet.size = frames;
          worklet.buffer = new Float32Array(frames * worklet.channels);
        }
        const toWorklet = towardController.onmessage;
        this.port = { onmessage: null, postMessage(data) {
          toWorklet({ data });
          if (data.type === 'credit') creditFrames++;
          observe();
        } };
        towardController.onmessage = (event) => this.port.onmessage?.(event);
      }
      connect() {}
      disconnect() {}
    },
    MediaStream: class {},
  };
  const captureSocket = {
    get connected() { return socket.connected; },
    timeout(ms) {
      return { emit(event, payload, callback) {
        if (event !== 'pilot:chunk') return socket.timeout(ms).emit(event, payload, callback);
        const started = performance.now();
        return socket.timeout(chunkAckMs).emit(event, payload, (err, reply) => {
          traceRow({ stage: 'client_attempt', seq: payload.sequence,
            outcome: err ? 'timeout' : reply?.type ?? 'missing_response', attempt_ms: performance.now() - started });
          callback(err, reply);
        });
      } };
    },
  };
  controller = new MultiTrackCapture(captureSocket, id, () => {}, environment);
  // Accelerated graph time cannot calibrate against a real browser/server clock.
  controller.calibrate = async () => {};
  const inputTrack = { kind: 'audio', readyState: 'live', getSettings: () => ({ channelCount: 1 }),
    addEventListener() {}, removeEventListener() {} };
  await controller.start(inputTrack, grant.turn_id);
  assert.ok(controller.trackId && worklet);
  track = { track_id: controller.trackId };
  const captureWallStart = performance.now();
  captureStarted = true;
  evidence.status = 'CAPTURING';
  checkpoint();
  observePoll = setInterval(() => {
    if (pendingPoll) return;
    pendingPoll = readProgress().then(result => {
      if (Number.isFinite(result.backlog_s)) {
        lastBacklog = result.backlog_s;
        polls.push(lastBacklog);
      }
      if (committedSamples / rate - lastReport >= Math.min(300, duration / 3)) {
        lastReport = committedSamples / rate;
        saveProgress(result);
      }
    }).catch(error => { (evidence.pollErrors ??= []).push(error.message); }).finally(() => { pendingPoll = null; });
  }, 500);
  const silence = new Float32Array(frames);
  const input = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
  let scheduleIndex = 0;
  while (generated < duration * rate) {
    // Anchor to the source clock. Accumulated timer wake-up lag would otherwise underload a long 1× run.
    const expectedWall = captureWallStart + (generated / rate) * 1000 / speed;
    while (performance.now() < expectedWall) await delay(Math.ceil(expectedWall - performance.now()));
    if (backlogLimit && lastBacklog > backlogLimit) {
      backlogWaits++;
      while (lastBacklog > backlogLimit && !controller.failure) await delay(100);
    }
    if (speed !== 1 && worklet.credits <= creditFloor) {
      delays++;
      const pressureStart = performance.now();
      while (worklet.credits <= creditFloor && !controller.failure) await delay(1);
      pressureWaitMs += performance.now() - pressureStart;
    }
    assert.ok(!controller.failure && !worklet.failed, controller.failure || 'worklet failure');
    const sourceSeconds = generated / rate;
    while (scheduleIndex < scheduled.length - 1 && sourceSeconds >= scheduled[scheduleIndex + 1].at) scheduleIndex++;
    const { at, from, to } = scheduled[scheduleIndex];
    const sourceFrame = generated - at * rate + from * rate;
    const chunk = sourceSeconds >= at && sourceFrame < to * rate ? input.subarray(sourceFrame, sourceFrame + frames) : silence;
    worklet.process([[chunk]]);
    generated += frames;
    audioGraph.currentFrame = generated;
    audioGraph.currentTime = generated / rate;
    observe();
    await yieldLoop();
  }
  if (speed === 1) {
    const scheduledEnd = captureWallStart + duration * 1000;
    while (performance.now() < scheduledEnd) await delay(Math.ceil(scheduledEnd - performance.now()));
  }
  await controller.stop();
  flushedAt = performance.now();
  finishedCaptureMs = performance.now() - captureWallStart;
  assert.equal(committedSamples, duration * rate);
  if (speed === 1) assert.ok(finishedCaptureMs >= duration * 1000, 'Source ran faster than 1×');
  evidence.status = 'DRAINING';
  saveProgress(await readProgress());
  const deadline = Date.now() + 15 * 60_000;
  let progress;
  do {
    if (Date.now() >= deadline) throw Error('Timed out draining S02');
    progress = await readProgress();
    if (progress.status === 'FINALIZED') break;
    assert.ok(!/BLOCKED|INCOMPLETE/.test(progress.status || ''), progress.status);
    if (Date.now() - startedAt > (evidence.checkpoints.at(-1)?.wall_ms || 0) + 30_000) saveProgress(progress);
    await delay(250);
  } while (true);
  const caughtUpMs = performance.now() - captureWallStart;
  const awaitedCoverage = (scheduled.at(-1).at - 2) * 1000;
  for (let until = Date.now() + 180_000; !(evidence.recaps.at(-1)?.covered_through_ms >= awaitedCoverage);) {
    assert.ok(Date.now() < until, 'Automatic recap did not reach last scheduled speech');
    await delay(500);
  }
  await pilot.mlConsumer.poll(id);
  const state = capture.required(id);
  const dir = capture.dir(id);
  const sealedTrack = state.tracks.find(t => t.track_id === track.track_id);
  assert.equal(sealedTrack.streaming_requested, false);
  const journal = new DatabaseSync(path.join(dir, 'live_s02_shadow.sqlite'), { readOnly: true });
  const rows = journal.prepare("SELECT row FROM events WHERE status='FINAL'").all().map(({ row }) => JSON.parse(row));
  const ids = new Set(rows.map(row => row.segment_id));
  assert.ok(rows.length && evidence.inference.every(job => job.segmentIds.every(id => ids.has(id))));
  assert.ok(evidence.recaps.every(recap => recap.topics.length && recap.topics.every(topic =>
    topic.sourceIds.length && topic.sourceIds.every(id => ids.has(id)))));
  const pages = journal.prepare('SELECT response FROM snapshots WHERE identity=?').all(pilot.mlConsumer.service.identity);
  assert.ok(pages.some(({ response }) => {
    const page = JSON.parse(response);
    return page.namespace === 'live_s02_shadow' && (page.segments.length || page.unmapped_segments.length);
  }));
  assert.ok(!fs.existsSync(path.join(dir, 'streaming.sqlite')) && capture.streaming.callCount === 0);
  const maxCropSeconds = Math.max(...rows.map(r => (r.context_sample_end - r.context_sample_start) / rate));
  assert.ok(maxCropSeconds <= 10 && rows.every(r => r.merge_gap_ms === 300));
  journal.close();
  const index = capture.chunkIndex(sealedTrack);
  let firstSample = 0, sequences = 0;
  for (const chunk of index) {
    assert.equal(chunk.sequence, sequences++);
    assert.equal(chunk.first_sample, firstSample);
    firstSample += chunk.sample_count;
  }
  assert.equal(firstSample, duration * rate);
  assert.equal(acks.length, duration * rate / frames);
  assert.equal(creditFrames, acks.length);
  assert.ifError(traceError);
  sampleEventLoop();
  Object.assign(evidence, { capture_wall_ms: finishedCaptureMs, drain_ms: caughtUpMs - finishedCaptureMs,
    acks_ms: stats(acks), acks_over_2000_ms: acks.filter(ms => ms > 2000).length,
    ack_stages: summarizedTrace(), retry_outcomes: retryOutcomes,
    backlog_seconds: stats(polls), min_credits: creditMin, max_worklet_backlog: maxBacklog,
    returned_credits: creditFrames, simulated_source_waits: delays, source_wait_ms: pressureWaitMs, backlog_waits: backlogWaits,
    worklet_errors: workletErrors, pcm_bytes: sealedTrack.bytes, samples: firstSample, commits: sequences,
    s01_calls: capture.streaming.callCount, s01_journal_exists: false,
    s02_final_rows: rows.length, s02_final_nonempty: rows.filter(r => r.text.trim()).length,
    s02_status: progress.status, s02_max_crop_seconds: maxCropSeconds, ml_pages: pages.length });
  evidence.status = 'PASS';
  saveProgress(progress);
  console.log(JSON.stringify({ status: evidence.status, evidence: path.join(output, 'result.json') }));
} catch (error) {
  evidence.status = 'FAIL';
  evidence.error = error.stack;
  evidence.last_state = { captureStarted, committedSamples, generated, creditFrames, creditMin, workletErrors,
    acks_ms: stats(acks), backlog_seconds: stats(polls), ack_stages: summarizedTrace(), retry_outcomes: retryOutcomes };
  checkpoint();
  throw error;
} finally {
  clearInterval(observePoll);
  clearInterval(eventLoopTimer);
  eventLoop.disable();
  await pendingPoll;
  controller?.dispose();
  socket.disconnect();
  pilot.close();
  await new Promise(resolve => trace.end(resolve));
  await new Promise(resolve => io.close(resolve));
}
