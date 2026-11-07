import express from "express";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";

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
    }, 120000);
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

export async function buildWorkspaceContext(ownerEmail, tasksCollection, eventsCollection) {
  const [tasksDb, eventsDb] = await Promise.all([tasksCollection(), eventsCollection()]);
  const [taskRows, eventRows] = await Promise.all([
    tasksDb.find({ ownerEmail }).sort({ updatedAt: -1 }).limit(50).toArray(),
    eventsDb.find({ ownerEmail }).sort({ start: 1 }).limit(50).toArray(),
  ]);
  return {
    tasks: taskRows
      .filter((t) => t.status !== "cancelled")
      .map((t) => ({
        id: t.id,
        version: t.version || 1,
        title: t.title,
        owner: t.owner || null,
        deadline: t.deadline || null,
        status: t.status || "open",
      })),
    events: eventRows
      .filter((e) => e.status !== "cancelled")
      .map((e) => ({
        id: e.id,
        version: e.version || 1,
        title: e.title,
        start: e.start,
        end: e.end,
        participants: e.participants || [],
        location: e.location || null,
        status: e.status || "scheduled",
      })),
  };
}

export function actionsRouter({
  tasksCollection,
  eventsCollection,
  runsCollection,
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

  router.get("/state", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const [tasksDb, eventsDb, runsDb] = await Promise.all([
      tasksCollection(),
      eventsCollection(),
      runsCollection(),
    ]);
    const [taskRows, eventRows, runRows] = await Promise.all([
      tasksDb.find({ ownerEmail }).sort({ updatedAt: -1 }).limit(100).toArray(),
      eventsDb.find({ ownerEmail }).sort({ start: 1 }).limit(100).toArray(),
      runsDb.find({ ownerEmail }).sort({ createdAt: -1 }).limit(20).toArray(),
    ]);
    res.set("Cache-Control", "no-store").json({
      tasks: taskRows.map(cleanPublicRecord),
      events: eventRows.map(cleanPublicRecord),
      transcriptRuns: runRows.map(cleanPublicRecord),
    });
  }));

  router.post("/proposals/apply", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const body = req.body || {};
    const proposalId = String(body.proposalId || body.proposal_id || "").trim();
    if (!proposalId) throw new ActionError(400, "proposalId is required for idempotent approval.");
    const operation = String(body.operation || "").trim();
    if (!OPERATIONS.has(operation)) throw new ActionError(400, `Unsupported operation: ${operation}`);

    const [tasksDb, eventsDb] = await Promise.all([tasksCollection(), eventsCollection()]);
    const [allTasks, allEvents] = await Promise.all([
      tasksDb.find({ ownerEmail }).toArray(),
      eventsDb.find({ ownerEmail }).toArray(),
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

    if (operation === "create_task") {
      const title = String(body.title || "").trim();
      if (!title) throw new ActionError(400, "Task title is required.");
      const deadline = parseOptionalIso(body.deadline, "Task deadline");
      const record = {
        id: randomUUID(),
        ownerEmail,
        title: title.slice(0, 240),
        description: body.description ? String(body.description).trim().slice(0, 2000) : null,
        owner: body.owner ? String(body.owner).trim().slice(0, 120) : null,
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
          nextFields.owner = body.owner ? String(body.owner).trim().slice(0, 120) : null;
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

      await tasksDb.updateOne({ id: targetId, ownerEmail }, { $set: nextFields });
      const updated = { ...current, ...nextFields };
      return res.json({ alreadyApplied: false, kind: "task", item: cleanPublicRecord(updated) });
    }

    if (operation === "create_event") {
      const title = String(body.title || "").trim();
      if (!title) throw new ActionError(400, "Event title is required.");
      const { start, end } = parseEventWindow(body.start, body.end);
      const conflicts = findOverlaps(allEvents, start, end);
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
      const conflicts = findOverlaps(allEvents, start, end, targetId);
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

    await eventsDb.updateOne({ id: targetId, ownerEmail }, { $set: nextEventFields });
    const updatedEvent = { ...currentEvent, ...nextEventFields };
    return res.json({ alreadyApplied: false, kind: "event", item: cleanPublicRecord(updatedEvent) });
  }));

  router.patch("/tasks/:id", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const tasksDb = await tasksCollection();
    const current = await tasksDb.findOne({ id: req.params.id, ownerEmail });
    if (!current) throw new ActionError(404, "Task not found.");
    const updates = { updatedAt: new Date().toISOString(), version: (current.version || 1) + 1 };
    if (req.body.status && ["open", "completed", "cancelled"].includes(req.body.status)) {
      updates.status = req.body.status;
    }
    if (req.body.title !== undefined && String(req.body.title).trim()) {
      updates.title = String(req.body.title).trim().slice(0, 240);
    }
    if (req.body.owner !== undefined) {
      updates.owner = req.body.owner ? String(req.body.owner).trim().slice(0, 120) : null;
    }
    if (req.body.deadline !== undefined) {
      updates.deadline = parseOptionalIso(req.body.deadline, "Task deadline");
    }
    await tasksDb.updateOne({ id: current.id, ownerEmail }, { $set: updates });
    res.json(cleanPublicRecord({ ...current, ...updates }));
  }));

  router.patch("/events/:id", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const eventsDb = await eventsCollection();
    const current = await eventsDb.findOne({ id: req.params.id, ownerEmail });
    if (!current) throw new ActionError(404, "Event not found.");
    const updates = { updatedAt: new Date().toISOString(), version: (current.version || 1) + 1 };
    if (req.body.status && ["scheduled", "cancelled"].includes(req.body.status)) {
      updates.status = req.body.status;
    }
    if (req.body.title !== undefined && String(req.body.title).trim()) {
      updates.title = String(req.body.title).trim().slice(0, 240);
    }
    await eventsDb.updateOne({ id: current.id, ownerEmail }, { $set: updates });
    res.json(cleanPublicRecord({ ...current, ...updates }));
  }));

  router.post("/analyze-transcript", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const profile = req.body?.profile || "fast";
    if (!["fast", "deep"].includes(profile)) throw new ActionError(400, "Invalid Gemini profile.");
    const rawText = String(req.body?.rawText || "").trim();
    if (!rawText) throw new ActionError(400, "Please provide a meeting transcript to analyze.");
    if (rawText.length > 55000) {
      throw new ActionError(413, "Transcript exceeds the 55,000-character budget. Please analyze a shorter excerpt.");
    }
    const meetingStartedAt = parseOptionalIso(req.body?.meetingStartedAt, "Meeting start time");
    const title = String(req.body?.title || "Independent transcript run").trim().slice(0, 200);
    const runId = randomUUID();
    const workspaceContext = await buildWorkspaceContext(ownerEmail, tasksCollection, eventsCollection);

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
