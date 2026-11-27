import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as pause } from "node:timers/promises";

import { defaultPythonRunner } from "../../apps/backend/actions/routes.js";
import { createLiveAnalyzer } from "../../apps/backend/live/analyzer.js";
import { createRouterWorker } from "../../apps/backend/live/routerWorker.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { values: flags } = parseArgs({ options: {
  "run-llm": { type: "boolean", default: false },
  "router-bundle": { type: "string" },
  "router-python": { type: "string" },
} });

const cases = [
  {
    id: "reschedule-demo",
    first: "Chốt buổi demo cho khách lúc 9 đến 10 giờ sáng thứ Sáu, ngày 27 tháng 11.",
    correction: "Dời lịch đó sang thứ Hai ngày 30 tháng 11. Giữ nguyên giờ bắt đầu và kết thúc.",
    draft: { operation: "create_event", title: "Demo cho khách", start: "2026-11-27T09:00:00+07:00", end: "2026-11-27T10:00:00+07:00" },
    changes: { start: "2026-11-30T09:00:00+07:00", end: "2026-11-30T10:00:00+07:00" },
  },
  {
    id: "reassign-report",
    first: "Mai nhận gửi báo cáo kiểm thử trước 5 giờ chiều thứ Sáu ngày 27 tháng 11.",
    correction: "Đổi người phụ trách việc đó sang Linh. Giữ nguyên hạn gửi.",
    draft: { operation: "create_task", title: "Gửi báo cáo kiểm thử", owner: "Mai", deadline: "2026-11-27T17:00:00+07:00" },
    changes: { owner: "Linh" },
  },
];

function segment(segment_id, text, start_ms) {
  return { segment_id, text, start_ms, end_ms: start_ms + 2_000, revision: 1,
    status: "FINAL", clock_status: "VALIDATED_RELATIVE", is_final: true, speaker_id: "Mai" };
}

function fixtureWorker(scenario, payload) {
  const [{ segment_id }] = payload.segments;
  const source_refs = [{ segment_id, revision: 1 }];
  const draft = { ...scenario.draft, proposal_id: "prop-1", status: "ready", source_refs };
  const [candidate] = payload.pendingCards || [];
  if (segment_id === "initial") return { proposal_batch: { proposals: [draft] } };
  if (candidate) return { proposal_batch: { proposals: [] }, draft_updates: [{
    card_id: candidate.card_id, changes: scenario.changes, source_refs,
  }] };
  return { proposal_batch: { proposals: [{ ...draft, ...scenario.changes }] } };
}

async function replay(scenario, pendingContextEnabled, router, worker) {
  const id = scenario.id;
  const first = segment("initial", scenario.first, 0);
  const second = segment("correction", scenario.correction, 180_000);
  let now = Date.parse("2026-11-26T09:00:00+07:00");
  let receiveRun;
  let calls = 0;
  const analyzer = createLiveAnalyzer({
    pendingContextEnabled, router, autoByDefault: false, roomSize: () => 1,
    now: () => now, defaultIntervalMs: 30_000, tickMs: 20,
    io: { to: () => ({ emit: (event, run) => { if (event === "live:run") receiveRun?.(run); } }) },
    store: { loadCards: async () => [], saveCard: async () => {}, saveRun: async () => {}, listRuns: async () => [] },
    loadMeeting: async () => ({}),
    loadContext: async () => ({ meeting: { output_language: "vi" }, tasks: [], events: [] }),
    runJob: async payload => { calls += 1; return worker(scenario, payload); },
  });
  const ingest = (segments, pending) => analyzer.ingestMultiTrackSnapshot(id, {
    status: "COMPLETE", clockRevisionResets: 0, meetingStartedAt: "2026-11-26T09:00:00+07:00",
    segments, pendingSegmentIds: [pending],
  });
  const evaluateWindow = async () => {
    const start = performance.now();
    let run;
    if (!router) {
      ({ run } = await analyzer.analyzeNow(id, "host@example.test"));
    } else {
      run = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Timed out replaying ${id}`)), 180_000);
        receiveRun = value => { clearTimeout(timeout); receiveRun = null; resolve(value); };
        now += 35_000;
      });
    }
    return { run, elapsedMs: Math.round(performance.now() - start) };
  };
  try {
    if (router) analyzer.updateSettings(id, { auto: true });
    ingest([first], "initial");
    const initial = await evaluateWindow();
    const initialId = initial.run?.newIds[0];
    ingest([first, second], "correction");
    const { run, elapsedMs } = await evaluateWindow();
    const { cards } = await analyzer.snapshot(id);
    const original = cards.find(card => card.id === initialId);
    const correct = Boolean(original && run?.updatedIds.includes(initialId)
      && Object.entries(scenario.changes).every(([key, value]) => {
        if (key === "start" || key === "end" || key === "deadline") return Date.parse(original.proposal[key]) === Date.parse(value);
        return original.proposal[key] === value;
      }));
    return { case: id, correct, duplicateCount: initialId ? run?.newIds.length ?? 0 : null,
      routerSkippedCorrection: run?.status === "skipped", suspectedRouterSkip: run?.draftContext?.suspectedRouterSkip ?? 0,
      status: run?.status ?? "no_run", initialCardCreated: Boolean(initialId), calls, elapsedMs,
      correctionInputTokens: run?.llmInputTokens ?? null };
  } finally {
    analyzer.dispose(id);
  }
}

function summarize(rows) {
  const analyzed = rows.filter(row => row.status === "ok");
  const latency = analyzed.map(row => row.elapsedMs).sort((a, b) => a - b);
  return {
    cases: rows.length, correct: rows.filter(row => row.correct).length,
    duplicateCount: rows.reduce((total, row) => total + (row.duplicateCount ?? 0), 0),
    skippedCorrections: rows.filter(row => row.routerSkippedCorrection).length,
    failed: rows.filter(row => !row.initialCardCreated || !["ok", "skipped"].includes(row.status)).length,
    inputTokens: analyzed.length && analyzed.every(row => row.correctionInputTokens !== null)
      ? analyzed.reduce((total, row) => total + row.correctionInputTokens, 0) : null,
    p95Ms: latency[Math.ceil(0.95 * latency.length) - 1] ?? null,
    rows,
  };
}

const python = flags["run-llm"] ? defaultPythonRunner({ projectRoot: root }) : null;
const worker = python ? (_, payload) => python(payload) : fixtureWorker;
const routerWorker = flags["router-bundle"] && createRouterWorker({
  projectRoot: root, bundle: flags["router-bundle"], executable: flags["router-python"],
});
const fixtureRouter = async ({ text }) => ({ decision: text.startsWith("Dời") ? "non" : "fast", qualified: true });

try {
  const phases = { fixed: null };
  if (routerWorker) {
    const until = Date.now() + 30_000;
    let probe;
    do {
      probe = await routerWorker.predict({ text: cases[0].first, context: "", draft_context: "" });
      if (probe.reason !== "unavailable") break;
      await pause(200);
    } while (Date.now() < until);
    if (!probe?.qualified) throw new Error("A ready, qualified router bundle is required for active replay.");
    phases.active = routerWorker.predict;
  } else if (!python) {
    phases.active = fixtureRouter;
  }
  const report = { mode: python ? "provider" : "fixture", phases: {} };
  for (const [phase, router] of Object.entries(phases)) {
    const comparison = {};
    for (const [label, enabled] of [["baseline", false], ["pending_context", true]]) {
      const results = [];
      for (const scenario of cases) results.push(await replay(scenario, enabled, router, worker));
      comparison[label] = summarize(results);
    }
    report.phases[phase] = comparison;
  }
  console.log(JSON.stringify(report, null, 2));
  if (Object.values(report.phases).some(phase => Object.values(phase).some(row => row.failed))) process.exitCode = 1;
} finally {
  routerWorker?.close();
}
