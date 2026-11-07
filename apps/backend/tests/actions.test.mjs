import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import express from "express";
import { actionsRouter } from "../actions/routes.js";

function memoryCollection() {
  const rows = new Map();
  const matches = (row, query = {}) =>
    Object.entries(query).every(([key, value]) => row[key] === value);
  return async () => ({
    insertOne: async (row) => rows.set(row.id, { ...row }),
    findOne: async (query) => [...rows.values()].find((row) => matches(row, query)) || null,
    updateOne: async (query, update) => {
      const found = [...rows.values()].find((row) => matches(row, query));
      if (found) Object.assign(found, update.$set);
    },
    find: (query = {}) => ({
      sort() { return this; },
      limit() { return this; },
      async toArray() { return [...rows.values()].filter((row) => matches(row, query)); },
    }),
  });
}

function createFixture(mockPythonResult) {
  const tasksCollection = memoryCollection();
  const eventsCollection = memoryCollection();
  const runsCollection = memoryCollection();
  const seenPayloads = [];
  const app = express();
  app.use(express.json());
  app.use((req, _, next) => {
    if (req.headers["x-user"]) req.session = { user: { emailId: req.headers["x-user"] } };
    next();
  });
  app.use(
    "/actions",
    actionsRouter({
      tasksCollection,
      eventsCollection,
      runsCollection,
      projectRoot: process.cwd(),
      runTranscriptJob: async (payload) => {
        seenPayloads.push(payload);
        return mockPythonResult || {
          assistant_status: "completed",
          assistant_response: "Summary ok",
          thought_summary: "Step 1: parse utterances.",
          transcripts: [{ segment_id: "segment-000000", start_ms: 0, end_ms: 4000, speaker_id: "Tri", text: "Deploy Azure." }],
          proposal_batch: {
            schema_version: "0.1.0",
            meeting_id: payload.meetingId,
            request_id: "req-1",
            result: "proposals",
            summary: "Summary ok",
            proposals: [
              {
                proposal_id: "lab-prop-1",
                operation: "create_task",
                title: "Deploy Azure VM",
                owner: "Tri",
                deadline: "2026-11-10T23:59:00+07:00",
                source_refs: [{ segment_id: "segment-000000", revision: 1 }],
                missing_fields: [],
                status: "ready",
              },
            ],
            questions: [],
          },
        };
      },
    }),
  );
  return { app, seenPayloads };
}

test("actions router enforces auth, owner isolation, idempotency, overlap warnings, and all 6 canonical operations", async () => {
  const { app, seenPayloads } = createFixture();
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/actions`;
  const owner = { "x-user": "tri@example.test", "content-type": "application/json" };
  const other = { "x-user": "other@example.test", "content-type": "application/json" };

  try {
    assert.equal((await fetch(`${base}/state`)).status, 403);

    // 1. create_task + idempotency
    const createdTaskRes = await fetch(`${base}/proposals/apply`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        proposalId: "p-task-1",
        operation: "create_task",
        title: "Provision Azure B2s_v2 VM",
        owner: "Tri",
        deadline: "2026-11-10T18:00:00+07:00",
      }),
    });
    assert.equal(createdTaskRes.status, 201);
    const createdTask = (await createdTaskRes.json()).item;
    assert.equal(createdTask.status, "open");
    assert.equal(createdTask.version, 1);

    const duplicateTaskRes = await fetch(`${base}/proposals/apply`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        proposalId: "p-task-1",
        operation: "create_task",
        title: "Should not duplicate",
      }),
    });
    assert.equal(duplicateTaskRes.status, 200);
    const dupBody = await duplicateTaskRes.json();
    assert.equal(dupBody.alreadyApplied, true);
    assert.equal(dupBody.item.id, createdTask.id);

    // 2. update_task
    const updatedTaskRes = await fetch(`${base}/proposals/apply`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        proposalId: "p-task-2",
        operation: "update_task",
        targetId: createdTask.id,
        deadline: "2026-11-11T18:00:00+07:00",
      }),
    });
    assert.equal(updatedTaskRes.status, 200);
    const updatedTask = (await updatedTaskRes.json()).item;
    assert.equal(updatedTask.version, 2);
    assert.equal(updatedTask.deadline, "2026-11-11T18:00:00+07:00");

    // Other user cannot update or see owner's task
    assert.equal((await fetch(`${base}/proposals/apply`, {
      method: "POST",
      headers: other,
      body: JSON.stringify({ proposalId: "p-other", operation: "cancel_task", targetId: createdTask.id }),
    })).status, 404);

    // 3. create_event + end > start validation + overlap conflict detection
    assert.equal((await fetch(`${base}/proposals/apply`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        proposalId: "p-ev-bad",
        operation: "create_event",
        title: "Invalid Event",
        start: "2026-11-12T15:00:00+07:00",
        end: "2026-11-12T14:00:00+07:00",
      }),
    })).status, 400);

    const ev1Res = await fetch(`${base}/proposals/apply`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        proposalId: "p-ev-1",
        operation: "create_event",
        title: "Architecture Sync",
        start: "2026-11-12T14:00:00+07:00",
        end: "2026-11-12T15:00:00+07:00",
        participants: ["Tri", "Quan"],
      }),
    });
    assert.equal(ev1Res.status, 201);
    const ev1 = (await ev1Res.json()).item;

    // Overlapping event without allowOverlap -> 409 EVENT_OVERLAP
    const overlapRes = await fetch(`${base}/proposals/apply`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        proposalId: "p-ev-overlap",
        operation: "create_event",
        title: "Overlapping Demo",
        start: "2026-11-12T14:30:00+07:00",
        end: "2026-11-12T15:30:00+07:00",
      }),
    });
    assert.equal(overlapRes.status, 409);
    assert.equal((await overlapRes.json()).code, "EVENT_OVERLAP");

    // Explicit user acceptance allowOverlap: true -> 201
    const acceptedOverlapRes = await fetch(`${base}/proposals/apply`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        proposalId: "p-ev-overlap",
        operation: "create_event",
        title: "Overlapping Demo",
        start: "2026-11-12T14:30:00+07:00",
        end: "2026-11-12T15:30:00+07:00",
        allowOverlap: true,
      }),
    });
    assert.equal(acceptedOverlapRes.status, 201);

    // 4. update_event
    const updatedEvRes = await fetch(`${base}/proposals/apply`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        proposalId: "p-ev-upd",
        operation: "update_event",
        targetId: ev1.id,
        start: "2026-11-12T16:00:00+07:00",
        end: "2026-11-12T17:00:00+07:00",
      }),
    });
    assert.equal(updatedEvRes.status, 200);

    // 5. Analyze transcript injects active workspaceContext
    const labRes = await fetch(`${base}/analyze-transcript`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        title: "Clean Benchmark Test",
        profile: "deep",
        meetingStartedAt: "2026-11-07T09:00:00+07:00",
        rawText: "[00:05] Tri: Deploy Azure VM.",
      }),
    });
    assert.equal(labRes.status, 201);
    const labRun = await labRes.json();
    assert.equal(labRun.thoughtSummary, "Step 1: parse utterances.");
    assert.equal(labRun.proposals.length, 1);
    assert.equal(seenPayloads[0].workspaceContext.tasks.length, 1);
    assert.equal(seenPayloads[0].workspaceContext.events.length, 2);

    // 6. cancel_task & cancel_event preserve history instead of deleting records
    const cancelTaskRes = await fetch(`${base}/proposals/apply`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        proposalId: "p-task-cancel",
        operation: "cancel_task",
        targetId: createdTask.id,
      }),
    });
    assert.equal(cancelTaskRes.status, 200);
    assert.equal((await cancelTaskRes.json()).item.status, "cancelled");

    const cancelEvRes = await fetch(`${base}/proposals/apply`, {
      method: "POST",
      headers: owner,
      body: JSON.stringify({
        proposalId: "p-ev-cancel",
        operation: "cancel_event",
        targetId: ev1.id,
      }),
    });
    assert.equal(cancelEvRes.status, 200);
    assert.equal((await cancelEvRes.json()).item.status, "cancelled");

    const state = await (await fetch(`${base}/state`, { headers: owner })).json();
    assert.equal(state.tasks.length, 1);
    assert.equal(state.tasks[0].history.length, 3);
    assert.equal(state.events.length, 2);
    assert.equal(state.transcriptRuns.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
