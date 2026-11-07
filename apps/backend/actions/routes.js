import express from "express";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { buildMemberDirectory, listAccessibleProjects } from "../data/projects.js";

const OPERATIONS = new Set([
  "create_task",
  "update_task",
  "cancel_task",
  "create_event",
  "update_event",
  "cancel_event",
]);
const TZ_ISO_RE = /(?:Z|[+-]\d{2}:\d{2})$/;

export class ActionError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function cleanPublicRecord(row) {
  if (!row) return null;
  const copy = { ...row };
  delete copy._id;
  delete copy.ownerEmail;
  return copy;
}

function parseOptionalIso(raw, fieldLabel) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const text = String(raw).trim();
  if (!TZ_ISO_RE.test(text) || Number.isNaN(Date.parse(text))) {
    throw new ActionError(400, `${fieldLabel} must be a valid ISO-8601 timestamp with timezone offset.`);
  }
  return text;
}

function parseEventWindow(startRaw, endRaw) {
  const start = parseOptionalIso(startRaw, "Event start time");
  const end = parseOptionalIso(endRaw, "Event end time");
  if (!start || !end) {
    throw new ActionError(400, "Calendar events require both start and end timestamps with timezone offset.");
  }
  if (Date.parse(end) <= Date.parse(start)) {
    throw new ActionError(400, "Event end time must be strictly after start time.");
  }
  return { start, end };
}

function findOverlaps(existingEvents, startIso, endIso, excludeId = null) {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  return existingEvents
    .filter((ev) => ev.status !== "cancelled" && ev.id !== excludeId)
    .filter((ev) => {
      const evStart = Date.parse(ev.start);
      const evEnd = Date.parse(ev.end);
      return Number.isFinite(evStart) && Number.isFinite(evEnd) && evStart < endMs && startMs < evEnd;
    })
    .map((ev) => ({ id: ev.id, title: ev.title, start: ev.start, end: ev.end }));
}

function defaultPythonRunner({ projectRoot }) {
  const python = process.env.MEDIA_PYTHON_EXECUTABLE || path.join(
    projectRoot,
    process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python",
  );
  return (payload) => new Promise((resolve, reject) => {
    const child = spawn(python, ["-m", "meeting_api.transcript_job"], {
      cwd: projectRoot,
      windowsHide: true,
      env: { ...process.env, MIA_PROJECT_ROOT: projectRoot, PYTHONUNBUFFERED: "1" },
    });
    const out = [];
    const err = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new ActionError(504, "Gemini transcript analysis timed out. Please retry."));
    }, 150000);
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.once("error", () => {
      clearTimeout(timer);
      reject(new ActionError(503, "Python analysis runtime is unavailable on the server."));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new ActionError(502, "Transcript analysis worker failed. Check server configuration and retry."));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(out).toString("utf8")));
      } catch {
        reject(new ActionError(502, "Transcript analysis worker returned invalid JSON."));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

async function queryScopedRows(db, ownerEmail, accessibleProjectIds, sortSpec, limitCount) {
  if (!accessibleProjectIds || accessibleProjectIds.size === 0) {
    return db.find({ ownerEmail }).sort(sortSpec).limit(limitCount).toArray();
  }
  const projectList = [...accessibleProjectIds];
  return db
    .find({ $or: [{ ownerEmail }, { projectId: { $in: projectList } }] })
    .sort(sortSpec)
    .limit(limitCount)
    .toArray();
}

export async function buildWorkspaceContext(
  ownerEmail,
  tasksCollection,
  eventsCollection,
  {
    projectId = null,
    participants = [],
    projectsCollection = null,
    usersCollection = null,
    mediaCollection = null,
    mediaJobs = null,
  } = {},
) {
  const accessibleProjects = projectsCollection
    ? await listAccessibleProjects(ownerEmail, { projectsCollection, usersCollection }).catch(() => [])
    : [];
  const accessibleProjectIds = new Set(accessibleProjects.map((p) => p.id));
  const activeProject =
    projectId && accessibleProjectIds.has(projectId)
      ? accessibleProjects.find((p) => p.id === projectId)
      : null;

  const [tasksDb, eventsDb] = await Promise.all([tasksCollection(), eventsCollection()]);
  const [rawTaskRows, rawEventRows] = await Promise.all([
    queryScopedRows(tasksDb, ownerEmail, accessibleProjectIds, { updatedAt: -1 }, 100),
    queryScopedRows(eventsDb, ownerEmail, accessibleProjectIds, { start: 1 }, 100),
  ]);

  const taskRows = activeProject
    ? rawTaskRows.filter((t) => t.projectId === activeProject.id)
    : rawTaskRows;
  const eventRows = activeProject
    ? rawEventRows.filter((e) => e.projectId === activeProject.id)
    : rawEventRows;

  let recentSummaries = [];
  if (activeProject && mediaCollection && mediaJobs) {
    try {
      const mediaDb = await mediaCollection();
      const recentMedia = await mediaDb
        .find({ projectId: activeProject.id })
        .sort({ uploadedAt: -1 })
        .limit(6)
        .toArray();
      for (const doc of recentMedia) {
        const resJson = mediaJobs.read(doc.id, "result.json");
        const summary = resJson?.proposal_batch?.summary;
        if (summary) {
          recentSummaries.push({
            media_id: doc.id,
            title: doc.title || "Meeting recording",
            meeting_started_at: doc.meetingStartedAt || doc.uploadedAt || null,
            summary,
          });
        }
        if (recentSummaries.length >= 4) break;
      }
    } catch {
      recentSummaries = [];
    }
  }

  const participantDirectory =
    projectsCollection || usersCollection
      ? await buildMemberDirectory(
          [ownerEmail, ...(participants || [])],
          activeProject ? [activeProject] : accessibleProjects,
          usersCollection,
        ).catch(() => ({}))
      : undefined;

  const context = {
    tasks: taskRows
      .filter((t) => t.status !== "cancelled")
      .slice(0, 50)
      .map((t) => ({
        id: t.id,
        version: t.version || 1,
        title: t.title,
        description: t.description || null,
        owner: t.owner || null,
        deadline: t.deadline || null,
        status: t.status || "open",
        projectId: t.projectId || null,
      })),
    events: eventRows
      .filter((e) => e.status !== "cancelled")
      .slice(0, 50)
      .map((e) => ({
        id: e.id,
        version: e.version || 1,
        title: e.title,
        start: e.start,
        end: e.end,
        participants: e.participants || [],
        location: e.location || null,
        status: e.status || "scheduled",
        projectId: e.projectId || null,
      })),
  };

  if (activeProject) {
    context.project = {
      id: activeProject.id,
      name: activeProject.name,
      description: activeProject.description || "",
      member_count: (activeProject.members || []).length,
      members: (activeProject.members || []).map((m) => ({
        name: m.name,
        email: m.email || null,
        aliases: m.aliases || "",
        role: m.role || "",
      })),
      recent_meeting_summaries: recentSummaries,
    };
  }
  if (participantDirectory && Object.keys(participantDirectory).length > 0) {
    context.participant_directory = participantDirectory;
  }

  return context;
}

export function actionsRouter({
  tasksCollection,
  eventsCollection,
  runsCollection,
  projectsCollection = null,
  usersCollection = null,
  mediaCollection = null,
  mediaJobs = null,
  projectRoot,
  runTranscriptJob = defaultPythonRunner({ projectRoot }),
}) {
  const router = express.Router();

  router.use((req, res, next) => {
    if (!req.session?.user?.emailId) {
      return res.status(403).json({ msg: "Please sign in to access workspace tasks and schedule." });
    }
    next();
  });

  const route = (handler) => async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (!res.headersSent) {
        res.status(error.status || 503).json({
          msg: error instanceof ActionError ? error.message : "Action service is temporarily unavailable.",
          ...(error instanceof ActionError ? error.extra : {}),
        });
      }
    }
  };

  const getProjectScope = async (email) => {
    if (!projectsCollection) return { projects: [], ids: new Set() };
    const list = await listAccessibleProjects(email, { projectsCollection, usersCollection }).catch(() => []);
    return { projects: list, ids: new Set(list.map((p) => p.id)) };
  };

  router.get("/state", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const { projects, ids } = await getProjectScope(ownerEmail);
    const [tasksDb, eventsDb, runsDb] = await Promise.all([
      tasksCollection(),
      eventsCollection(),
      runsCollection(),
    ]);
    const [taskRows, eventRows, runRows] = await Promise.all([
      queryScopedRows(tasksDb, ownerEmail, ids, { updatedAt: -1 }, 150),
      queryScopedRows(eventsDb, ownerEmail, ids, { start: 1 }, 150),
      queryScopedRows(runsDb, ownerEmail, ids, { createdAt: -1 }, 30),
    ]);
    res.set("Cache-Control", "no-store").json({
      tasks: taskRows.map(cleanPublicRecord),
      events: eventRows.map(cleanPublicRecord),
      transcriptRuns: runRows.map(cleanPublicRecord),
      projects,
    });
  }));

  router.post("/proposals/apply", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const body = req.body || {};
    const proposalId = String(body.proposalId || body.proposal_id || "").trim();
    if (!proposalId) throw new ActionError(400, "proposalId is required for idempotent approval.");
    const operation = String(body.operation || "").trim();
    if (!OPERATIONS.has(operation)) throw new ActionError(400, `Unsupported operation: ${operation}`);

    const { ids: accessibleProjectIds } = await getProjectScope(ownerEmail);
    const [tasksDb, eventsDb] = await Promise.all([tasksCollection(), eventsCollection()]);
    const [allTasks, allEvents] = await Promise.all([
      queryScopedRows(tasksDb, ownerEmail, accessibleProjectIds, { updatedAt: -1 }, 500),
      queryScopedRows(eventsDb, ownerEmail, accessibleProjectIds, { start: 1 }, 500),
    ]);

    // Idempotency check: never apply the same proposalId twice.
    const existingTask = allTasks.find((t) => (t.appliedProposalIds || []).includes(proposalId));
    if (existingTask) {
      return res.json({ alreadyApplied: true, kind: "task", item: cleanPublicRecord(existingTask) });
    }
    const existingEvent = allEvents.find((e) => (e.appliedProposalIds || []).includes(proposalId));
    if (existingEvent) {
      return res.json({ alreadyApplied: true, kind: "event", item: cleanPublicRecord(existingEvent) });
    }

    const now = new Date().toISOString();
    const sourceRefs = Array.isArray(body.sourceRefs || body.source_refs)
      ? (body.sourceRefs || body.source_refs)
      : [];
    const sourceMediaId = body.sourceMediaId ? String(body.sourceMediaId) : null;
    const sourceRunId = body.sourceRunId ? String(body.sourceRunId) : null;

    let resolvedProjectId = null;
    const requestedProjectId = body.projectId ? String(body.projectId).trim() : "";
    if (requestedProjectId && accessibleProjectIds.has(requestedProjectId)) {
      resolvedProjectId = requestedProjectId;
    } else if (!requestedProjectId && sourceMediaId && mediaCollection) {
      try {
        const mediaDb = await mediaCollection();
        const srcDoc = await mediaDb.findOne({ id: sourceMediaId });
        if (srcDoc?.projectId && accessibleProjectIds.has(srcDoc.projectId)) {
          resolvedProjectId = srcDoc.projectId;
        }
      } catch {
        /* ignore optional project inheritance */
      }
    } else if (!requestedProjectId && sourceRunId) {
      try {
        const runsDb = await runsCollection();
        const srcRun = await runsDb.findOne({ id: sourceRunId });
        if (srcRun?.projectId && accessibleProjectIds.has(srcRun.projectId)) {
          resolvedProjectId = srcRun.projectId;
        }
      } catch {
        /* ignore optional project inheritance */
      }
    }

    if (operation === "create_task") {
      const title = String(body.title || "").trim();
      if (!title) throw new ActionError(400, "Task title is required.");
      const deadline = parseOptionalIso(body.deadline, "Task deadline");
      const record = {
        id: randomUUID(),
        ownerEmail,
        projectId: resolvedProjectId,
        title: title.slice(0, 240),
        description: body.description ? String(body.description).trim().slice(0, 2000) : null,
        owner: body.owner ? String(body.owner).trim().slice(0, 200) : null,
        deadline,
        status: "open",
        version: 1,
        sourceMediaId,
        sourceRunId,
        sourceRefs,
        appliedProposalIds: [proposalId],
        history: [{ action: "create_task", proposalId, at: now }],
        createdAt: now,
        updatedAt: now,
      };
      await tasksDb.insertOne(record);
      return res.status(201).json({ alreadyApplied: false, kind: "task", item: cleanPublicRecord(record) });
    }

    if (operation === "update_task" || operation === "cancel_task") {
      const targetId = String(body.targetId || body.target_id || "").trim();
      if (!targetId) throw new ActionError(400, `targetId is required for ${operation}.`);
      const current = allTasks.find((t) => t.id === targetId);
      if (!current) throw new ActionError(404, "Target task was not found in your workspace.");

      const nextFields = {
        version: (current.version || 1) + 1,
        updatedAt: now,
        appliedProposalIds: [...(current.appliedProposalIds || []), proposalId],
      };
      if (body.projectId !== undefined) {
        nextFields.projectId = resolvedProjectId;
      }

      if (operation === "cancel_task") {
        nextFields.status = "cancelled";
        nextFields.cancelledAt = now;
        nextFields.history = [
          ...(current.history || []),
          { action: "cancel_task", proposalId, at: now, previousStatus: current.status },
        ];
      } else {
        if (body.title !== undefined && String(body.title).trim()) {
          nextFields.title = String(body.title).trim().slice(0, 240);
        }
        if (body.description !== undefined) {
          nextFields.description = body.description ? String(body.description).trim().slice(0, 2000) : null;
        }
        if (body.owner !== undefined) {
          nextFields.owner = body.owner ? String(body.owner).trim().slice(0, 200) : null;
        }
        if (body.deadline !== undefined) {
          nextFields.deadline = parseOptionalIso(body.deadline, "Task deadline");
        }
        if (body.status && ["open", "completed", "cancelled"].includes(body.status)) {
          nextFields.status = body.status;
        }
        nextFields.history = [
          ...(current.history || []),
          { action: "update_task", proposalId, at: now, previousVersion: current.version || 1 },
        ];
      }

      const filter = current.projectId && accessibleProjectIds.has(current.projectId)
        ? { id: targetId }
        : { id: targetId, ownerEmail };
      await tasksDb.updateOne(filter, { $set: nextFields });
      const updated = { ...current, ...nextFields };
      return res.json({ alreadyApplied: false, kind: "task", item: cleanPublicRecord(updated) });
    }

    if (operation === "create_event") {
      const title = String(body.title || "").trim();
      if (!title) throw new ActionError(400, "Event title is required.");
      const { start, end } = parseEventWindow(body.start, body.end);
      const overlapPool = resolvedProjectId
        ? allEvents.filter((e) => e.projectId === resolvedProjectId)
        : allEvents.filter((e) => e.ownerEmail === ownerEmail);
      const conflicts = findOverlaps(overlapPool, start, end);
      if (conflicts.length && body.allowOverlap !== true) {
        throw new ActionError(
          409,
          "This event overlaps with an existing scheduled event. Confirm overlap to schedule anyway.",
          { code: "EVENT_OVERLAP", conflicts },
        );
      }
      const participants = Array.isArray(body.participants)
        ? body.participants.map((p) => String(p).trim()).filter(Boolean)
        : String(body.participants || "").split(",").map((p) => p.trim()).filter(Boolean);
      const record = {
        id: randomUUID(),
        ownerEmail,
        projectId: resolvedProjectId,
        title: title.slice(0, 240),
        description: body.description ? String(body.description).trim().slice(0, 2000) : null,
        start,
        end,
        participants,
        location: body.location ? String(body.location).trim().slice(0, 240) : null,
        status: "scheduled",
        version: 1,
        sourceMediaId,
        sourceRunId,
        sourceRefs,
        appliedProposalIds: [proposalId],
        history: [{ action: "create_event", proposalId, at: now }],
        createdAt: now,
        updatedAt: now,
      };
      await eventsDb.insertOne(record);
      return res.status(201).json({ alreadyApplied: false, kind: "event", item: cleanPublicRecord(record) });
    }

    // update_event or cancel_event
    const targetId = String(body.targetId || body.target_id || "").trim();
    if (!targetId) throw new ActionError(400, `targetId is required for ${operation}.`);
    const currentEvent = allEvents.find((e) => e.id === targetId);
    if (!currentEvent) throw new ActionError(404, "Target calendar event was not found in your workspace.");

    const nextEventFields = {
      version: (currentEvent.version || 1) + 1,
      updatedAt: now,
      appliedProposalIds: [...(currentEvent.appliedProposalIds || []), proposalId],
    };
    if (body.projectId !== undefined) {
      nextEventFields.projectId = resolvedProjectId;
    }

    if (operation === "cancel_event") {
      nextEventFields.status = "cancelled";
      nextEventFields.cancelledAt = now;
      nextEventFields.history = [
        ...(currentEvent.history || []),
        { action: "cancel_event", proposalId, at: now, previousStatus: currentEvent.status },
      ];
    } else {
      const mergedStart = body.start !== undefined ? body.start : currentEvent.start;
      const mergedEnd = body.end !== undefined ? body.end : currentEvent.end;
      const { start, end } = parseEventWindow(mergedStart, mergedEnd);
      const effectiveProject = nextEventFields.projectId !== undefined ? nextEventFields.projectId : currentEvent.projectId;
      const overlapPool = effectiveProject
        ? allEvents.filter((e) => e.projectId === effectiveProject)
        : allEvents.filter((e) => e.ownerEmail === ownerEmail);
      const conflicts = findOverlaps(overlapPool, start, end, targetId);
      if (conflicts.length && body.allowOverlap !== true) {
        throw new ActionError(
          409,
          "Updated event time overlaps with another scheduled event. Confirm overlap to save anyway.",
          { code: "EVENT_OVERLAP", conflicts },
        );
      }
      nextEventFields.start = start;
      nextEventFields.end = end;
      if (body.title !== undefined && String(body.title).trim()) {
        nextEventFields.title = String(body.title).trim().slice(0, 240);
      }
      if (body.description !== undefined) {
        nextEventFields.description = body.description ? String(body.description).trim().slice(0, 2000) : null;
      }
      if (body.location !== undefined) {
        nextEventFields.location = body.location ? String(body.location).trim().slice(0, 240) : null;
      }
      if (body.participants !== undefined) {
        nextEventFields.participants = Array.isArray(body.participants)
          ? body.participants.map((p) => String(p).trim()).filter(Boolean)
          : String(body.participants || "").split(",").map((p) => p.trim()).filter(Boolean);
      }
      nextEventFields.history = [
        ...(currentEvent.history || []),
        { action: "update_event", proposalId, at: now, previousVersion: currentEvent.version || 1 },
      ];
    }

    const filter = currentEvent.projectId && accessibleProjectIds.has(currentEvent.projectId)
      ? { id: targetId }
      : { id: targetId, ownerEmail };
    await eventsDb.updateOne(filter, { $set: nextEventFields });
    const updatedEvent = { ...currentEvent, ...nextEventFields };
    return res.json({ alreadyApplied: false, kind: "event", item: cleanPublicRecord(updatedEvent) });
  }));

  router.patch("/tasks/:id", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const { ids: accessibleProjectIds } = await getProjectScope(ownerEmail);
    const tasksDb = await tasksCollection();
    const scoped = await queryScopedRows(tasksDb, ownerEmail, accessibleProjectIds, { updatedAt: -1 }, 500);
    const current = scoped.find((t) => t.id === req.params.id);
    if (!current) throw new ActionError(404, "Task not found.");
    const updates = { updatedAt: new Date().toISOString(), version: (current.version || 1) + 1 };
    if (req.body.status && ["open", "completed", "cancelled"].includes(req.body.status)) {
      updates.status = req.body.status;
    }
    if (req.body.title !== undefined && String(req.body.title).trim()) {
      updates.title = String(req.body.title).trim().slice(0, 240);
    }
    if (req.body.owner !== undefined) {
      updates.owner = req.body.owner ? String(req.body.owner).trim().slice(0, 200) : null;
    }
    if (req.body.deadline !== undefined) {
      updates.deadline = parseOptionalIso(req.body.deadline, "Task deadline");
    }
    if (req.body.projectId !== undefined) {
      const pid = req.body.projectId ? String(req.body.projectId).trim() : "";
      updates.projectId = pid && accessibleProjectIds.has(pid) ? pid : null;
    }
    const filter = current.projectId && accessibleProjectIds.has(current.projectId)
      ? { id: current.id }
      : { id: current.id, ownerEmail };
    await tasksDb.updateOne(filter, { $set: updates });
    res.json(cleanPublicRecord({ ...current, ...updates }));
  }));

  router.patch("/events/:id", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const { ids: accessibleProjectIds } = await getProjectScope(ownerEmail);
    const eventsDb = await eventsCollection();
    const scoped = await queryScopedRows(eventsDb, ownerEmail, accessibleProjectIds, { start: 1 }, 500);
    const current = scoped.find((e) => e.id === req.params.id);
    if (!current) throw new ActionError(404, "Event not found.");
    const updates = { updatedAt: new Date().toISOString(), version: (current.version || 1) + 1 };
    if (req.body.status && ["scheduled", "cancelled"].includes(req.body.status)) {
      updates.status = req.body.status;
    }
    if (req.body.title !== undefined && String(req.body.title).trim()) {
      updates.title = String(req.body.title).trim().slice(0, 240);
    }
    if (req.body.projectId !== undefined) {
      const pid = req.body.projectId ? String(req.body.projectId).trim() : "";
      updates.projectId = pid && accessibleProjectIds.has(pid) ? pid : null;
    }
    const filter = current.projectId && accessibleProjectIds.has(current.projectId)
      ? { id: current.id }
      : { id: current.id, ownerEmail };
    await eventsDb.updateOne(filter, { $set: updates });
    res.json(cleanPublicRecord({ ...current, ...updates }));
  }));

  router.post("/analyze-transcript", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const profile = req.body?.profile || "deep";
    if (!["fast", "deep"].includes(profile)) throw new ActionError(400, "Invalid Gemini profile.");
    const rawText = String(req.body?.rawText || "").trim();
    if (!rawText) throw new ActionError(400, "Please provide a meeting transcript to analyze.");
    if (rawText.length > 55000) {
      throw new ActionError(413, "Transcript exceeds the 55,000-character budget. Please analyze a shorter excerpt.");
    }
    const meetingStartedAt = parseOptionalIso(req.body?.meetingStartedAt, "Meeting start time");
    const title = String(req.body?.title || "Independent transcript run").trim().slice(0, 200);
    const { ids: accessibleProjectIds } = await getProjectScope(ownerEmail);
    const requestedProjectId = req.body?.projectId ? String(req.body.projectId).trim() : "";
    const resolvedProjectId = requestedProjectId && accessibleProjectIds.has(requestedProjectId)
      ? requestedProjectId
      : null;

    const runId = randomUUID();
    const workspaceContext = await buildWorkspaceContext(ownerEmail, tasksCollection, eventsCollection, {
      projectId: resolvedProjectId,
      projectsCollection,
      usersCollection,
      mediaCollection,
      mediaJobs,
    });

    const pyResult = await runTranscriptJob({
      meetingId: runId,
      profile,
      meetingStartedAt,
      rawText,
      workspaceContext,
    });

    const record = {
      id: runId,
      ownerEmail,
      projectId: resolvedProjectId,
      title,
      profile,
      meetingStartedAt,
      createdAt: new Date().toISOString(),
      segmentCount: pyResult.transcripts?.length || 0,
      assistantStatus: pyResult.assistant_status || "failed",
      assistantResponse: pyResult.assistant_response || null,
      assistantError: pyResult.assistant_error || null,
      thoughtSummary: pyResult.thought_summary || null,
      proposalBatch: pyResult.proposal_batch || null,
      proposals: pyResult.proposal_batch?.proposals || [],
      questions: pyResult.proposal_batch?.questions || [],
      transcript: (pyResult.transcripts || []).map((seg) => ({
        ...seg,
        id: seg.segment_id,
        speaker: seg.speaker_id || "Unknown speaker",
      })),
    };

    const runsDb = await runsCollection();
    await runsDb.insertOne(record);
    res.status(201).json(cleanPublicRecord(record));
  }));

  return router;
}
