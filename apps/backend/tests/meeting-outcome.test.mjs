import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { Server } from "socket.io";
import { createMemoryCollection } from "../config/memoryCollection.js";
import { createMeetingOutcome } from "../meetings/outcome.js";
import { withEndedFlag } from "../controllers/meets.js";
import { withQuotes } from "../live/analyzer.js";
import { installMultiTrack } from "../multitrack/service.js";
import { CaptureStore } from "../multitrack/store.js";

const collection = (rows = []) => {
  const col = createMemoryCollection(`outcome-${randomUUID()}`);
  const ready = rows.length ? col.insertMany(rows) : Promise.resolve();
  return async () => { await ready; return col; };
};

test("proposal sources carry the spoken words even when the model left the quote out", () => {
  const segments = new Map([
    ["s1", { text: "  Quân   làm slide trước thứ Sáu " }],
    ["s2", { text: "x".repeat(300) }],
  ]);
  const draft = withQuotes({
    title: "Slides",
    source_refs: [{ segment_id: "s1" }, { segment_id: "s2", quote: "" }, { segment_id: "s3" }, { segment_id: "s1", quote: "kept" }],
  }, segments);
  assert.equal(draft.source_refs[0].quote, "Quân làm slide trước thứ Sáu");
  assert.equal(draft.source_refs[1].quote.length, 200);
  assert.ok(draft.source_refs[1].quote.endsWith("…"));
  assert.equal(draft.source_refs[2].quote, undefined, "unknown segment stays without a quote");
  assert.equal(draft.source_refs[3].quote, "kept");
  assert.deepEqual(withQuotes({ title: "No refs" }, segments), { title: "No refs" });
});

test("meeting outcome: summary, approved items of this meeting only, proposals still pending", async () => {
  const meetingId = "m-1";
  const outcome = createMeetingOutcome({
    liveProposals: collection([
      { id: "live-a", meetingId, status: "applied", proposal: { title: "Slides" }, createdAt: "1" },
      { id: "live-b", meetingId, status: "pending", proposal: { title: "Demo call", operation: "create_event" }, createdAt: "2" },
      { id: "live-c", meetingId: "other", status: "pending", proposal: { title: "Elsewhere" }, createdAt: "3" },
    ]),
    liveRuns: collection([
      { meetingId, status: "ok", summary: "Older summary", startedAt: "2026-11-25T10:00:00Z" },
      { meetingId, status: "ok", summary: "Team agreed on the launch.", startedAt: "2026-11-25T10:05:00Z" },
      { meetingId, status: "ok", result: "no_change", summary: "Internal transcript diagnostic.", startedAt: "2026-11-25T10:06:00Z" },
    ]),
    liveInsights: collection(),
    tasks: collection([
      { id: "t-old", appliedProposalIds: ["live-a"], ownerEmail: "Host@x.test", title: "Slides", owner: "Quân", createdAt: "1" },
      { id: "t-forged", appliedProposalIds: ["live-a"], ownerEmail: "quan@x.test", title: "Not approved by the host", createdAt: "1" },
      { id: "t-new", sourceMeetingId: meetingId, title: "Budget", createdAt: "2" },
      { id: "t-gone", sourceMeetingId: meetingId, title: "Deleted", deletedAt: "x", createdAt: "3" },
      { id: "t-cancel", sourceMeetingId: meetingId, title: "Cancelled", status: "cancelled", createdAt: "4" },
      { id: "t-other", sourceMeetingId: "other", title: "Other meeting", createdAt: "5" },
    ]),
    events: collection([
      { id: "e-1", sourceMeetingId: meetingId, title: "Review", start: "2026-12-01T09:00:00+07:00", end: "2026-12-01T10:00:00+07:00" },
    ]),
  });
  const result = await outcome({ meetId: meetingId, name: "Weekly", agenda: [], owner: { emailId: "host@x.test" } });
  assert.equal(result.title, "Weekly");
  assert.deepEqual(result.summary, { topics: [], agendaDone: [], text: "Team agreed on the launch.", partial: false });
  assert.deepEqual(result.tasks.map(({ id }) => id), ["t-old", "t-new"]);
  assert.equal(result.tasks[0].owner, "Quân");
  assert.deepEqual(result.events.map(({ id }) => id), ["e-1"]);
  assert.deepEqual(result.pending.map(({ id }) => id), ["live-b"]);
  assert.equal(JSON.stringify(result).includes("transcript"), false);
});

test("meeting outcome prefers the live recap topics and lists the agenda items covered", async () => {
  const meetingId = "m-2";
  const outcome = createMeetingOutcome({
    liveProposals: collection(), liveRuns: collection([{ meetingId, status: "ok", summary: "run summary", startedAt: "1" }]),
    liveInsights: collection([{ _id: meetingId, meetingId, recap: {
      topics: [{ title: "Launch", summary: "Moved to Friday.", sources: [{ id: "s1", startMs: 0 }] }],
      agendaProgress: [{ itemId: "agenda-1", sourceIds: ["s1"] }], partial: true,
    } }]),
    tasks: collection(), events: collection(),
  });
  const result = await outcome({ meetId: meetingId, name: "Sync", agenda: [{ id: "agenda-1", title: "Dates" }, { id: "agenda-2", title: "Budget" }] });
  assert.deepEqual(result.summary, {
    topics: [{ title: "Launch", summary: "Moved to Friday." }], agendaDone: ["Dates"], text: null, partial: true,
  });
  const pending = await outcome({ meetId: meetingId }, { jobId: "job", status: "pending", stage: "preparing" });
  assert.deepEqual(pending.summary, {
    topics: [], agendaDone: [], text: null, partial: false, reviewStatus: "pending", reviewStage: "preparing",
  });
});

test("transcripts, audio and exports are not served to users unless transcript access is on", async (t) => {
  const start = async (transcriptAccess) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mia-transcript-lock-"));
    const app = express();
    const server = createServer(app);
    const io = new Server(server);
    app.use((req, _, next) => { req.session = { user: { emailId: "host@example.test" } }; next(); });
    const pilot = installMultiTrack(app, io, {
      enabled: true, root, store: new CaptureStore(root), transcriptAccess,
      getMeeting: async () => ({ captureMode: "MULTITRACK", participants: ["host@example.test"], owner: { emailId: "host@example.test" } }),
    });
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    t.after(async () => {
      pilot.close(); io.close();
      await new Promise((ok) => server.close(ok));
      fs.rmSync(root, { recursive: true, force: true });
    });
    return `http://127.0.0.1:${server.address().port}`;
  };
  const id = randomUUID();
  const locked = await start(false);
  for (const route of ["streaming", "transcripts", "export.zip", "audio/track-1", "clock-audio/track-1", "s02-shadow", "demo/exchanges"]) {
    const res = await fetch(`${locked}/pilot/${id}/${route}`);
    assert.equal(res.status, 404, route);
    assert.deepEqual(await res.json(), { error: "Not available" }, route);
  }
  const open = await start(true);
  const res = await fetch(`${open}/pilot/${id}/streaming`);
  assert.notDeepEqual(await res.json(), { error: "Not available" }, "QA mode keeps the transcript routes");
});

test("meeting list marks the meetings whose host already pressed End", () => {
  const ended = new Set(["m-2"]);
  const rows = withEndedFlag([{ meetId: "m-1", name: "Open" }, { meetId: "m-2", name: "Done" }], (id) => ended.has(id));
  assert.deepEqual(rows.map(({ meetId, ended: flag }) => [meetId, flag]), [["m-1", false], ["m-2", true]]);
  assert.equal(withEndedFlag([{ meetId: "m-3" }])[0].ended, false, "no multi-track state: not ended");
});
