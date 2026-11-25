import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import express from "express";
import { projectsRouter } from "../projects/routes.js";
import { actionsRouter } from "../actions/routes.js";

function smartMemoryCollection(seed = []) {
  const rows = new Map();
  for (const item of seed) {
    rows.set(item.id || item.emailId, { ...item });
  }
  const matchClause = (row, query = {}) => {
    for (const [key, value] of Object.entries(query)) {
      if (key === "$or" && Array.isArray(value)) {
        if (!value.some((sub) => matchClause(row, sub))) return false;
        continue;
      }
      if (value && typeof value === "object" && !Array.isArray(value) && "$in" in value) {
        if (!value.$in.includes(row[key])) return false;
        continue;
      }
      // A MongoDB null equality also matches documents with the field absent.
      if (row[key] !== value && !(value === null && row[key] === undefined)) return false;
    }
    return true;
  };
  return async () => ({
    insertOne: async (row) => {
      rows.set(row.id || row.emailId, { ...row });
      return { acknowledged: true, insertedId: row.id || row.emailId };
    },
    findOne: async (query) => [...rows.values()].find((row) => matchClause(row, query)) || null,
    updateOne: async (query, update) => {
      const found = [...rows.values()].find((row) => matchClause(row, query));
      if (found && update.$set) Object.assign(found, update.$set);
    },
    deleteOne: async (query) => {
      const found = [...rows.values()].find((row) => matchClause(row, query));
      if (found) rows.delete(found.id || found.emailId);
    },
    find: (query = {}) => ({
      sort() { return this; },
      limit() { return this; },
      async toArray() { return [...rows.values()].filter((row) => matchClause(row, query)); },
    }),
  });
}

test("projects router manages team roster + aliases and shares project state & LLM context across members", async () => {
  const usersCollection = smartMemoryCollection([
    { emailId: "vmtriz234@gmail.com", displayName: "Minh Trí" },
    { emailId: "minhquannp2211@gmail.com", displayName: "Minh Quân" },
    { emailId: "cmm@gmail.com", displayName: "Hải Hiên" },
  ]);
  const projectsCollection = smartMemoryCollection();
  const tasksCollection = smartMemoryCollection();
  const eventsCollection = smartMemoryCollection();
  const runsCollection = smartMemoryCollection();
  const seenPayloads = [];

  const app = express();
  app.use(express.json());
  app.use((req, _, next) => {
    if (req.headers["x-user"]) {
      req.session = {
        user: {
          emailId: req.headers["x-user"],
          displayName: req.headers["x-name"] || "",
        },
      };
    }
    next();
  });
  app.use("/projects", projectsRouter({ projectsCollection, usersCollection }));
  app.use(
    "/actions",
    actionsRouter({
      tasksCollection,
      eventsCollection,
      runsCollection,
      projectsCollection,
      usersCollection,
      projectRoot: process.cwd(),
      runTranscriptJob: async (payload) => {
        seenPayloads.push(payload);
        return {
          assistant_status: "completed",
          assistant_response: "OK",
          thought_summary: "Mapped Cơm Rang and Ông Long via project roster.",
          transcripts: [{ segment_id: "segment-000000", start_ms: 0, end_ms: 3000, speaker_id: "Minh Trí <vmtriz234@gmail.com>", text: "Video demo Cơm Rang làm đi ha." }],
          proposal_batch: {
            schema_version: "0.1.0",
            meeting_id: payload.meetingId,
            request_id: "req-proj",
            result: "proposals",
            summary: "Assigned demo video to Hải Hiên.",
            proposals: [],
            questions: [],
          },
        };
      },
    }),
  );

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  const tri = { "x-user": "vmtriz234@gmail.com", "content-type": "application/json" };
  const quan = { "x-user": "minhquannp2211@gmail.com", "content-type": "application/json" };
  const outsider = { "x-user": "outsider@gmail.com", "content-type": "application/json" };

  try {
    // Create project with 4 members including absent member Long & alias "Cơm Rang"
    const createRes = await fetch(`http://127.0.0.1:${port}/projects`, {
      method: "POST",
      headers: tri,
      body: JSON.stringify({
        name: "Meeting Intelligence Assistant",
        description: "3 modules: Audio ASR, LLM Intelligence, WebRTC UI.",
        members: [
          { name: "Minh Trí", email: "vmtriz234@gmail.com", aliases: "Trí, Host", role: "Lead" },
          { name: "Minh Quân", email: "minhquannp2211@gmail.com", aliases: "Ông Quân", role: "Slides" },
          { name: "Hải Hiên", email: "cmm@gmail.com", aliases: "Cơm Rang", role: "Demo Video" },
          { name: "Hoàng Long", email: "long@gmail.com", aliases: "Ông Long", role: "Slides" },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    const { project } = await createRes.json();
    assert.equal(project.isAdmin, true);
    assert.equal(project.members.length, 1, "invited people are pending until they accept");
    assert.equal(project.pendingMembers.length, 3);

    // Before accepting, Quan only sees an invitation
    const before = (await (await fetch(`http://127.0.0.1:${port}/projects`, { headers: quan })).json()).projects;
    assert.equal(before.length, 0);
    const invites = (await (await fetch(`http://127.0.0.1:${port}/projects/invites`, { headers: quan })).json()).invites;
    assert.deepEqual(invites.map((i) => i.id), [project.id]);
    // Quan and Hiên accept; Long has not answered yet
    for (const user of ["minhquannp2211@gmail.com", "cmm@gmail.com"]) {
      const ok = await fetch(`http://127.0.0.1:${port}/projects/${project.id}/accept`, {
        method: "POST", headers: { "x-user": user, "content-type": "application/json" },
      });
      assert.equal(ok.status, 200);
    }

    // Teammate Quan sees the project; outsider does not
    const quanProjects = (await (await fetch(`http://127.0.0.1:${port}/projects`, { headers: quan })).json()).projects;
    assert.equal(quanProjects.length, 1);
    assert.equal(quanProjects[0].id, project.id);
    const outsiderProjects = (await (await fetch(`http://127.0.0.1:${port}/projects`, { headers: outsider })).json()).projects;
    assert.equal(outsiderProjects.length, 0);

    // Create a project-scoped task and verify Quan also sees it in /actions/state
    const taskRes = await fetch(`http://127.0.0.1:${port}/actions/proposals/apply`, {
      method: "POST",
      headers: tri,
      body: JSON.stringify({
        proposalId: "proj-task-1",
        operation: "create_task",
        projectId: project.id,
        title: "Prepare presentation slides",
        owner: "Minh Quân <minhquannp2211@gmail.com>",
        deadline: "2026-11-08T12:00:00+07:00",
      }),
    });
    assert.equal(taskRes.status, 201);

    const quanState = await (await fetch(`http://127.0.0.1:${port}/actions/state`, { headers: quan })).json();
    assert.equal(quanState.tasks.length, 1);
    assert.equal(quanState.tasks[0].projectId, project.id);

    // Long is still pending: he cannot be assigned a task
    const pendingOwner = await fetch(`http://127.0.0.1:${port}/actions/proposals/apply`, {
      method: "POST",
      headers: tri,
      body: JSON.stringify({ proposalId: "proj-task-2", operation: "create_task", projectId: project.id,
        title: "Slides", owner: "Hoàng Long <long@gmail.com>" }),
    });
    assert.equal(pendingOwner.status, 400);

    // Analyze transcript with projectId -> passes project context (accepted members only), aliases, and tasks
    const runRes = await fetch(`http://127.0.0.1:${port}/actions/analyze-transcript`, {
      method: "POST",
      headers: tri,
      body: JSON.stringify({
        title: "Project Standup",
        projectId: project.id,
        rawText: "[00:10] Minh Trí: Video demo Cơm Rang làm đi ha.",
      }),
    });
    assert.equal(runRes.status, 201);
    assert.equal(seenPayloads[0].profile, "deep");
    assert.equal(seenPayloads[0].workspaceContext.project.name, "Meeting Intelligence Assistant");
    assert.equal(seenPayloads[0].workspaceContext.project.member_count, 3, "pending Long is not shown to the AI");
    assert.ok(!seenPayloads[0].workspaceContext.project.members.some((m) => m.email === "long@gmail.com"));
    assert.equal(seenPayloads[0].workspaceContext.project.members.find((m) => m.email === "cmm@gmail.com").role, "Demo Video");
    assert.equal(
      seenPayloads[0].workspaceContext.project.members.find((m) => m.email === "cmm@gmail.com").aliases,
      "Cơm Rang",
    );
    assert.equal(seenPayloads[0].workspaceContext.tasks.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
