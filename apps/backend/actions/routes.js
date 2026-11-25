import express from "express";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { buildMemberDirectory, listAccessibleProjects } from "../data/projects.js";
import { canUserViewMedia, extractMediaEmails, isUserMediaHost } from "../media/routes.js";
import { createSoftDelete } from "../data/softDelete.js";
import { emailsIn, resolveMemberEmails, safeNotify } from "../notifications/service.js";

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

function isRowManager(row, viewerEmail, ownedProjectIds = new Set()) {
  if (!row || !viewerEmail) return true;
  const emailLower = String(viewerEmail).trim().toLowerCase();
  if (String(row.ownerEmail || "").trim().toLowerCase() === emailLower) return true;
  if (row.projectId && ownedProjectIds.has(row.projectId)) return true;
  return false;
}

function cleanPublicRecord(row, viewerEmail = null, ownedProjectIds = new Set()) {
  if (!row) return null;
  const copy = { ...row };
  const canManage = isRowManager(row, viewerEmail, ownedProjectIds);
  copy.canManage = canManage;
  copy.isShared = !canManage;
  delete copy._id;
  delete copy.ownerEmail;
  delete copy.sharedWithEmails;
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

export function findOverlaps(existingEvents, startIso, endIso, excludeId = null) {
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

export function defaultPythonRunner({ projectRoot }) {
  const venvDir = process.env.MULTITRACK_RUNTIME_VENV || path.join(projectRoot, ".venv");
  const venvPy = path.join(venvDir, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const python = process.env.MEDIA_PYTHON_EXECUTABLE || (
    fs.existsSync(venvPy)
      ? venvPy
      : (process.env.MULTITRACK_PY_LAUNCHER || (process.platform === "win32" ? "py" : "python3"))
  );
  const pyPath = ["apps/api/src", "packages/audio/src", "packages/contracts/src", "packages/intelligence/src"]
    .map((p) => path.join(projectRoot, p))
    .concat(process.env.PYTHONPATH ? [process.env.PYTHONPATH] : [])
    .join(path.delimiter);
  return (payload) => new Promise((resolve, reject) => {
    const child = spawn(python, ["-m", "meeting_api.transcript_job"], {
      cwd: projectRoot,
      windowsHide: true,
      env: { ...process.env, MIA_PROJECT_ROOT: projectRoot, PYTHONPATH: pyPath, PYTHONUNBUFFERED: "1" },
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

async function resolveAccessibleMedia(ownerEmail, accessibleProjectIds, ownedProjectIds, mediaCollection) {
  if (!mediaCollection) {
    return { accessibleMediaIds: new Set(), hostedMediaIds: new Set(), mediaById: new Map() };
  }
  const emailLower = String(ownerEmail || "").trim().toLowerCase();
  const accessibleMediaIds = new Set();
  const hostedMediaIds = new Set();
  const mediaById = new Map();
  try {
    const mediaDb = await mediaCollection();
    const ownedDocs = await mediaDb.find({ ownerEmail }).limit(200).toArray();
    for (const d of ownedDocs) mediaById.set(d.id, d);
    try {
      const orClauses = [
        { participantEmails: emailLower },
        { participants: ownerEmail },
        { participants: emailLower },
      ];
      if (accessibleProjectIds.size > 0) {
        orClauses.push({ projectId: { $in: [...accessibleProjectIds] } });
      }
      const sharedDocs = await mediaDb.find({ $or: orClauses }).limit(200).toArray();
      for (const d of sharedDocs) {
        if (canUserViewMedia(d, ownerEmail, accessibleProjectIds)) {
          mediaById.set(d.id, d);
        }
      }
    } catch {
      /* Fallback if custom test mock does not support $or */
    }
    for (const doc of mediaById.values()) {
      accessibleMediaIds.add(doc.id);
      if (isUserMediaHost(doc, ownerEmail, ownedProjectIds)) {
        hostedMediaIds.add(doc.id);
      }
    }
  } catch {
    /* ignore optional media lookup failure */
  }
  return { accessibleMediaIds, hostedMediaIds, mediaById };
}

function canUserViewActionRow(row, email, accessibleProjectIds, accessibleMediaIds) {
  if (!row || !email) return false;
  const emailLower = String(email).trim().toLowerCase();
  if (String(row.ownerEmail || "").trim().toLowerCase() === emailLower) return true;
  if (row.projectId && accessibleProjectIds.has(row.projectId)) return true;
  if (row.sourceMediaId && accessibleMediaIds.has(row.sourceMediaId)) return true;
  const sharedEmails = extractMediaEmails([
    ...(row.sharedWithEmails || []),
    row.owner || "",
    ...(row.participants || []),
  ]);
  return sharedEmails.has(emailLower);
}

async function queryScopedRows(
  db,
  ownerEmail,
  { accessibleProjectIds = new Set(), accessibleMediaIds = new Set(), enableSharedLookup = false } = {},
  sortSpec,
  limitCount,
) {
  // Soft-deleted rows (waiting for their undo window to pass) are invisible everywhere.
  const visible = (rows) => rows.filter((row) => !row.deletedAt);
  if (!enableSharedLookup && accessibleProjectIds.size === 0 && accessibleMediaIds.size === 0) {
    return visible(await db.find({ ownerEmail }).sort(sortSpec).limit(limitCount).toArray());
  }
  const emailLower = String(ownerEmail || "").trim().toLowerCase();
  const byId = new Map();
  const ownedRows = await db.find({ ownerEmail }).sort(sortSpec).limit(limitCount).toArray();
  for (const r of ownedRows) byId.set(r.id, r);

  try {
    const orClauses = [
      { sharedWithEmails: emailLower },
      { owner: ownerEmail },
      { owner: emailLower },
      { participants: ownerEmail },
      { participants: emailLower },
    ];
    if (accessibleProjectIds.size > 0) {
      orClauses.push({ projectId: { $in: [...accessibleProjectIds] } });
    }
    if (accessibleMediaIds.size > 0) {
      orClauses.push({ sourceMediaId: { $in: [...accessibleMediaIds] } });
    }
    const sharedRows = await db.find({ $or: orClauses }).sort(sortSpec).limit(limitCount).toArray();
    for (const r of sharedRows) {
      if (canUserViewActionRow(r, ownerEmail, accessibleProjectIds, accessibleMediaIds)) {
        byId.set(r.id, r);
      }
    }
  } catch {
    /* Fallback if test mock does not support $or */
  }

  return visible([...byId.values()]).slice(0, limitCount);
}

/**
 * A task may only be assigned to people of the same project (or, without a project, to yourself /
 * people from the source meeting). Plain spoken names without an email are kept as-is.
 */
export function assertAssignableOwner(ownerText, allowedEmails, hasProject) {
  for (const email of emailsIn(ownerText || "")) {
    if (!allowedEmails.has(email)) {
      throw new ActionError(400, hasProject
        ? "The assignee must be a member of this project."
        : "Without a project, a task can only be assigned to you or a meeting participant.");
    }
  }
}

/** What the host wrote about this meeting (name, purpose, agenda, length) for Gemini; null when empty. */
export function meetingContextFor(meeting) {
  const title = String(meeting?.name || "").trim();
  const purpose = String(meeting?.purpose || "").trim();
  const agenda = (Array.isArray(meeting?.agenda) ? meeting.agenda : [])
    .map((item) => String((typeof item === "string" ? item : item?.title) || "").trim())
    .filter(Boolean);
  const duration = Number.isInteger(meeting?.durationMinutes) ? meeting.durationMinutes : null;
  if (!purpose && !agenda.length && !meeting?.outputLanguage) return null;
  return {
    title: title || null,
    purpose,
    ...(agenda.length ? { agenda } : {}),
    ...(duration ? { duration_minutes: duration } : {}),
    ...(meeting?.outputLanguage ? { output_language: meeting.outputLanguage } : {}),
  };
}

/** An earlier online-meeting recording may feed the AI only for people who were in that meeting. */
export function canUseMeetingSummary(doc, email) {
  const me = String(email || "").trim().toLowerCase();
  if (!me) return false;
  if (String(doc?.ownerEmail || "").toLowerCase() === me) return true;
  return [...(doc?.participantEmails || []), ...(doc?.participants || [])]
    .some((value) => String(value || "").toLowerCase() === me);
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
    meeting = null,
    sharedParticipants = null,
  } = {},
) {
  const emailLower = String(ownerEmail || "").trim().toLowerCase();
  const accessibleProjects = projectsCollection
    ? await listAccessibleProjects(ownerEmail, { projectsCollection, usersCollection }).catch(() => [])
    : [];
  const accessibleProjectIds = new Set(accessibleProjects.map((p) => p.id));
  const ownedProjectIds = new Set(
    accessibleProjects
      .filter((p) => String(p.ownerEmail || "").trim().toLowerCase() === emailLower)
      .map((p) => p.id),
  );
  const activeProject =
    projectId && accessibleProjectIds.has(projectId)
      ? accessibleProjects.find((p) => p.id === projectId)
      : null;

  const { accessibleMediaIds } = await resolveAccessibleMedia(
    ownerEmail,
    accessibleProjectIds,
    ownedProjectIds,
    mediaCollection,
  );
  const enableSharedLookup = Boolean(projectsCollection || mediaCollection);

  const [tasksDb, eventsDb] = await Promise.all([tasksCollection(), eventsCollection()]);
  const loadRows = (db, sort) => activeProject
    ? db.find({ projectId: activeProject.id, deletedAt: null }).sort(sort).limit(100).toArray()
    : queryScopedRows(db, ownerEmail, { accessibleProjectIds, accessibleMediaIds, enableSharedLookup }, sort, 100);
  const [rawTaskRows, rawEventRows] = await Promise.all([
    loadRows(tasksDb, { updatedAt: -1 }),
    loadRows(eventsDb, { start: 1 }),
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
        .find({ projectId: activeProject.id, deletedAt: null })
        .sort({ uploadedAt: -1 })
        .limit(6)
        .toArray();
      for (const doc of recentMedia) {
        if (doc.meetId && meeting?.meetId && doc.meetId === meeting.meetId) continue; // this meeting itself
        // Online-meeting recordings: only when the viewer took part in that meeting.
        if (doc.meetId && !canUseMeetingSummary(doc, emailLower)) continue;
        if (sharedParticipants && (!doc.meetId || !sharedParticipants.every((email) => canUseMeetingSummary(doc, email)))) continue;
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
        role: m.responsibility || "",
        is_admin: Boolean(m.isAdmin),
      })),
      recent_meeting_summaries: recentSummaries,
    };
  }
  if (participantDirectory && Object.keys(participantDirectory).length > 0) {
    context.participant_directory = participantDirectory;
  }
  const meetingContext = meetingContextFor(meeting);
  if (meetingContext) context.meeting = meetingContext;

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
  loadMeeting = null,
  runTranscriptJob = defaultPythonRunner({ projectRoot }),
  taskTrash = createSoftDelete({ collection: tasksCollection, idField: "id" }),
  notifier = null,
}) {
  const router = express.Router();

  // People who may be assigned / notified for an item: project members, the source meeting's
  // participants and the acting user. Nobody outside that circle is ever notified.
  const peopleFor = (scope, projectId, actorEmail, extraEmails = []) => {
    const members = projectId ? (scope.projects.find((p) => p.id === projectId)?.members || []) : [];
    const allowed = new Set([
      String(actorEmail || "").toLowerCase(),
      ...members.map((m) => String(m.email || "").toLowerCase()),
      ...extractMediaEmails(extraEmails),
    ].filter(Boolean));
    return { members, allowed };
  };
  const sourceParticipants = (scope, row) => {
    const doc = row?.sourceMediaId ? scope.mediaById?.get(row.sourceMediaId) : null;
    return doc ? [...(doc.participantEmails || []), ...(doc.participants || [])] : [];
  };
  const notifyItem = (req, type, item, recipients, people, detail = null) => safeNotify(notifier, recipients, {
    type,
    title: item.title,
    actorEmail: req.session.user.emailId,
    actorName: req.session.user.displayName || "",
    projectId: item.projectId || null,
    link: type.startsWith("task") ? "/workspace?view=tasks" : "/workspace?view=schedule",
    detail,
    allowed: people.allowed,
  });
  const ownerEmails = (owner, people) => resolveMemberEmails(owner ? [owner] : [], people.members);
  const participantEmails = (list, people) => resolveMemberEmails(list || [], people.members);
  // After a task changed (any route): new assignee, deadline moved, or cancelled.
  const notifyTaskChange = (req, before, after, people) => {
    const nowOwners = ownerEmails(after.owner, people);
    if (after.status === "cancelled" && before?.status !== "cancelled") {
      notifyItem(req, "task_cancelled", after, nowOwners, people);
      return;
    }
    const oldOwners = before ? ownerEmails(before.owner, people) : new Set();
    const newlyAssigned = [...nowOwners].filter((e) => !oldOwners.has(e));
    if (newlyAssigned.length) {
      notifyItem(req, "task_assigned", after, newlyAssigned, people, { deadline: after.deadline || null });
    }
    if (before && (before.deadline || null) !== (after.deadline || null)) {
      notifyItem(req, "task_deadline", after, [...nowOwners].filter((e) => oldOwners.has(e)), people, {
        deadline: after.deadline || null, previous: before.deadline || null,
      });
    }
  };
  // After an event changed: new participants, time moved, or cancelled.
  const notifyEventChange = (req, before, after, people) => {
    const current = participantEmails(after.participants, people);
    if (after.status === "cancelled" && before?.status !== "cancelled") {
      notifyItem(req, "event_cancelled", after, current, people, { start: after.start, end: after.end });
      return;
    }
    const old = before ? participantEmails(before.participants, people) : new Set();
    const added = [...current].filter((e) => !old.has(e));
    if (added.length) notifyItem(req, "event_created", after, added, people, { start: after.start, end: after.end });
    if (before && (before.start !== after.start || before.end !== after.end)) {
      notifyItem(req, "event_updated", after, [...current].filter((e) => old.has(e)), people, {
        start: after.start, end: after.end, previousStart: before.start, previousEnd: before.end,
      });
    }
  };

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

  const getUserAccessScope = async (email) => {
    const emailLower = String(email || "").trim().toLowerCase();
    const projects = projectsCollection
      ? await listAccessibleProjects(email, { projectsCollection, usersCollection }).catch(() => [])
      : [];
    const accessibleProjectIds = new Set(projects.map((p) => p.id));
    const ownedProjectIds = new Set(
      projects
        .filter((p) => String(p.ownerEmail || "").trim().toLowerCase() === emailLower)
        .map((p) => p.id),
    );
    const { accessibleMediaIds, hostedMediaIds, mediaById } = await resolveAccessibleMedia(
      email,
      accessibleProjectIds,
      ownedProjectIds,
      mediaCollection,
    );
    const enableSharedLookup = Boolean(projectsCollection || mediaCollection);
    return {
      projects,
      accessibleProjectIds,
      ownedProjectIds,
      accessibleMediaIds,
      hostedMediaIds,
      mediaById,
      enableSharedLookup,
    };
  };

  router.get("/state", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const scope = await getUserAccessScope(ownerEmail);
    const [tasksDb, eventsDb, runsDb] = await Promise.all([
      tasksCollection(),
      eventsCollection(),
      runsCollection(),
    ]);
    const [taskRows, eventRows, runRows] = await Promise.all([
      queryScopedRows(tasksDb, ownerEmail, scope, { updatedAt: -1 }, 150),
      queryScopedRows(eventsDb, ownerEmail, scope, { start: 1 }, 150),
      queryScopedRows(
        runsDb,
        ownerEmail,
        { accessibleProjectIds: scope.accessibleProjectIds, enableSharedLookup: Boolean(projectsCollection) },
        { createdAt: -1 },
        30,
      ),
    ]);
    res.set("Cache-Control", "no-store").json({
      tasks: taskRows.map((r) => cleanPublicRecord(r, ownerEmail, scope.ownedProjectIds)),
      events: eventRows.map((r) => cleanPublicRecord(r, ownerEmail, scope.ownedProjectIds)),
      transcriptRuns: runRows.map((r) => cleanPublicRecord(r, ownerEmail, scope.ownedProjectIds)),
      projects: scope.projects,
    });
  }));

  router.post("/proposals/apply", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const body = req.body || {};
    const proposalId = String(body.proposalId || body.proposal_id || "").trim();
    if (!proposalId) throw new ActionError(400, "proposalId is required for idempotent approval.");
    const operation = String(body.operation || "").trim();
    if (!OPERATIONS.has(operation)) throw new ActionError(400, `Unsupported operation: ${operation}`);

    const scope = await getUserAccessScope(ownerEmail);
    const { accessibleProjectIds, ownedProjectIds } = scope;
    const sourceMediaId = body.sourceMediaId ? String(body.sourceMediaId).trim() : null;
    const sourceRunId = body.sourceRunId ? String(body.sourceRunId).trim() : null;

    // Enforce Host-only approval when applying AI proposals from a meeting recording!
    let srcMediaDoc = null;
    if (sourceMediaId && mediaCollection) {
      const mediaDb = await mediaCollection();
      srcMediaDoc = scope.mediaById.get(sourceMediaId) || await mediaDb.findOne({ id: sourceMediaId });
      if (!srcMediaDoc) {
        throw new ActionError(404, "Source meeting recording was not found.");
      }
      if (!isUserMediaHost(srcMediaDoc, ownerEmail, ownedProjectIds)) {
        throw new ActionError(
          403,
          "Only the meeting host can approve or apply AI proposals for this recording. Approved items sync to all participants automatically.",
        );
      }
    }

    // Live meeting proposals: only the meeting host may apply them.
    const sourceMeetingId = body.sourceMeetingId ? String(body.sourceMeetingId).trim() : null;
    let srcMeetingDoc = null;
    if (sourceMeetingId) {
      if (!loadMeeting) throw new ActionError(400, "Live meeting approval is not configured.");
      srcMeetingDoc = await loadMeeting(sourceMeetingId).catch(() => null);
      if (!srcMeetingDoc) throw new ActionError(404, "Source meeting was not found.");
      const hostEmail = srcMeetingDoc.owner?.emailId || "";
      if (hostEmail && hostEmail !== ownerEmail) {
        throw new ActionError(403, "Only the meeting host can apply live AI proposals.");
      }
    }

    const [tasksDb, eventsDb] = await Promise.all([tasksCollection(), eventsCollection()]);
    const [allTasks, allEvents] = await Promise.all([
      queryScopedRows(tasksDb, ownerEmail, scope, { updatedAt: -1 }, 500),
      queryScopedRows(eventsDb, ownerEmail, scope, { start: 1 }, 500),
    ]);

    // Idempotency check: never apply the same proposalId twice.
    const existingTask = allTasks.find((t) => (t.appliedProposalIds || []).includes(proposalId));
    if (existingTask) {
      return res.json({
        alreadyApplied: true,
        kind: "task",
        item: cleanPublicRecord(existingTask, ownerEmail, ownedProjectIds),
      });
    }
    const existingEvent = allEvents.find((e) => (e.appliedProposalIds || []).includes(proposalId));
    if (existingEvent) {
      return res.json({
        alreadyApplied: true,
        kind: "event",
        item: cleanPublicRecord(existingEvent, ownerEmail, ownedProjectIds),
      });
    }

    const now = new Date().toISOString();
    const sourceRefs = Array.isArray(body.sourceRefs || body.source_refs)
      ? (body.sourceRefs || body.source_refs)
      : [];

    let resolvedProjectId = null;
    const requestedProjectId = body.projectId ? String(body.projectId).trim() : "";
    if (requestedProjectId && accessibleProjectIds.has(requestedProjectId)) {
      resolvedProjectId = requestedProjectId;
    } else if (!requestedProjectId && srcMediaDoc?.projectId && accessibleProjectIds.has(srcMediaDoc.projectId)) {
      resolvedProjectId = srcMediaDoc.projectId;
    } else if (!requestedProjectId && srcMeetingDoc?.projectId && accessibleProjectIds.has(srcMeetingDoc.projectId)) {
      resolvedProjectId = srcMeetingDoc.projectId;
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

    const projectMemberEmails = resolvedProjectId
      ? (scope.projects.find((p) => p.id === resolvedProjectId)?.members || [])
          .map((m) => m.email)
          .filter(Boolean)
      : [];
    const mediaParticipantEmails = [
      ...(srcMediaDoc ? [...(srcMediaDoc.participantEmails || []), ...(srcMediaDoc.participants || [])] : []),
      ...(Array.isArray(srcMeetingDoc?.participants) ? srcMeetingDoc.participants : []),
    ];

    const buildSharedEmails = (...extraValues) => [
      ...extractMediaEmails([
        ownerEmail,
        ...projectMemberEmails,
        ...mediaParticipantEmails,
        ...extraValues,
      ]),
    ];

    if (operation === "create_task") {
      const title = String(body.title || "").trim();
      if (!title) throw new ActionError(400, "Task title is required.");
      const deadline = parseOptionalIso(body.deadline, "Task deadline");
      const ownerText = body.owner ? String(body.owner).trim().slice(0, 200) : null;
      const people = peopleFor(scope, resolvedProjectId, ownerEmail, mediaParticipantEmails);
      assertAssignableOwner(ownerText, people.allowed, Boolean(resolvedProjectId));
      const record = {
        id: randomUUID(),
        ownerEmail,
        projectId: resolvedProjectId,
        sharedWithEmails: buildSharedEmails(ownerText),
        title: title.slice(0, 240),
        description: body.description ? String(body.description).trim().slice(0, 2000) : null,
        owner: ownerText,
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
      notifyTaskChange(req, null, record, people);
      return res.status(201).json({
        alreadyApplied: false,
        kind: "task",
        item: cleanPublicRecord(record, ownerEmail, ownedProjectIds),
      });
    }

    if (operation === "update_task" || operation === "cancel_task") {
      const targetId = String(body.targetId || body.target_id || "").trim();
      if (!targetId) throw new ActionError(400, `targetId is required for ${operation}.`);
      const current = allTasks.find((t) => t.id === targetId);
      if (!current) throw new ActionError(404, "Target task was not found in your workspace.");
      if (!isRowManager(current, ownerEmail, ownedProjectIds)) {
        throw new ActionError(403, "Only the host can modify or cancel this task via proposals.");
      }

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
          const effectiveProject = nextFields.projectId !== undefined ? nextFields.projectId : current.projectId;
          assertAssignableOwner(
            nextFields.owner,
            peopleFor(scope, effectiveProject, ownerEmail,
              [...mediaParticipantEmails, ...sourceParticipants(scope, current)]).allowed,
            Boolean(effectiveProject),
          );
        }
        if (body.deadline !== undefined) {
          nextFields.deadline = parseOptionalIso(body.deadline, "Task deadline");
        }
        if (body.status && ["open", "completed", "cancelled"].includes(body.status)) {
          nextFields.status = body.status;
        }
        nextFields.sharedWithEmails = buildSharedEmails(
          ...(current.sharedWithEmails || []),
          nextFields.owner !== undefined ? nextFields.owner : current.owner,
        );
        nextFields.history = [
          ...(current.history || []),
          { action: "update_task", proposalId, at: now, previousVersion: current.version || 1 },
        ];
      }

      await tasksDb.updateOne({ id: targetId }, { $set: nextFields });
      const updated = { ...current, ...nextFields };
      notifyTaskChange(req, current, updated, peopleFor(scope, updated.projectId, ownerEmail,
        [...mediaParticipantEmails, ...sourceParticipants(scope, current)]));
      return res.json({
        alreadyApplied: false,
        kind: "task",
        item: cleanPublicRecord(updated, ownerEmail, ownedProjectIds),
      });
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
        sharedWithEmails: buildSharedEmails(...participants),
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
      notifyEventChange(req, null, record, peopleFor(scope, resolvedProjectId, ownerEmail, mediaParticipantEmails));
      return res.status(201).json({
        alreadyApplied: false,
        kind: "event",
        item: cleanPublicRecord(record, ownerEmail, ownedProjectIds),
      });
    }

    // update_event or cancel_event
    const targetId = String(body.targetId || body.target_id || "").trim();
    if (!targetId) throw new ActionError(400, `targetId is required for ${operation}.`);
    const currentEvent = allEvents.find((e) => e.id === targetId);
    if (!currentEvent) throw new ActionError(404, "Target calendar event was not found in your workspace.");
    if (!isRowManager(currentEvent, ownerEmail, ownedProjectIds)) {
      throw new ActionError(403, "Only the host can reschedule or cancel this event.");
    }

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
      nextEventFields.sharedWithEmails = buildSharedEmails(
        ...(currentEvent.sharedWithEmails || []),
        ...(nextEventFields.participants || currentEvent.participants || []),
      );
      nextEventFields.history = [
        ...(currentEvent.history || []),
        { action: "update_event", proposalId, at: now, previousVersion: currentEvent.version || 1 },
      ];
    }

    await eventsDb.updateOne({ id: targetId }, { $set: nextEventFields });
    const updatedEvent = { ...currentEvent, ...nextEventFields };
    notifyEventChange(req, currentEvent, updatedEvent, peopleFor(scope, updatedEvent.projectId, ownerEmail,
      [...mediaParticipantEmails, ...sourceParticipants(scope, currentEvent)]));
    return res.json({
      alreadyApplied: false,
      kind: "event",
      item: cleanPublicRecord(updatedEvent, ownerEmail, ownedProjectIds),
    });
  }));

  const trashIds = (body) => {
    const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.map(String))] : [];
    if (!ids.length || ids.length > 200) throw new ActionError(400, "Select between 1 and 200 tasks.");
    return ids;
  };

  // Soft delete tasks (managers only: task owner or project owner); undo within the window.
  router.post("/tasks/trash", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const ids = trashIds(req.body);
    const scope = await getUserAccessScope(ownerEmail);
    const scoped = await queryScopedRows(await tasksCollection(), ownerEmail, scope, { updatedAt: -1 }, 1000);
    for (const id of ids) {
      const task = scoped.find((t) => t.id === id);
      if (!task) throw new ActionError(404, "Task not found.");
      if (!isRowManager(task, ownerEmail, scope.ownedProjectIds)) {
        throw new ActionError(403, `Only the task creator or project owner can delete “${task.title}”.`);
      }
    }
    const { undoUntil } = await taskTrash.trash(ids);
    res.json({ ids, undoUntil, undoWindowMs: taskTrash.undoWindowMs });
  }));

  router.post("/tasks/restore", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const ids = trashIds(req.body);
    const scope = await getUserAccessScope(ownerEmail);
    const tasksDb = await tasksCollection();
    for (const id of ids) {
      const task = await tasksDb.findOne({ id });
      if (!task || !isRowManager(task, ownerEmail, scope.ownedProjectIds)) throw new ActionError(404, "Task not found.");
    }
    const restored = await taskTrash.restore(ids);
    if (restored.length < ids.length) throw new ActionError(410, "The undo window has passed; the task was deleted.");
    res.json({ ids: restored });
  }));

  router.patch("/tasks/:id", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const scope = await getUserAccessScope(ownerEmail);
    const { accessibleProjectIds, ownedProjectIds } = scope;
    const tasksDb = await tasksCollection();
    const scoped = await queryScopedRows(tasksDb, ownerEmail, scope, { updatedAt: -1 }, 500);
    const current = scoped.find((t) => t.id === req.params.id);
    if (!current) throw new ActionError(404, "Task not found.");

    const canManage = isRowManager(current, ownerEmail, ownedProjectIds);
    if (!canManage) {
      const requestedStatus = req.body?.status;
      const hasOtherEdits =
        req.body?.title !== undefined ||
        req.body?.owner !== undefined ||
        req.body?.deadline !== undefined ||
        req.body?.projectId !== undefined;
      if (hasOtherEdits || !["open", "completed"].includes(requestedStatus)) {
        throw new ActionError(403, "Only the host can cancel or edit task details.");
      }
    }

    const updates = { updatedAt: new Date().toISOString(), version: (current.version || 1) + 1 };
    if (req.body.status && ["open", "completed", "cancelled"].includes(req.body.status)) {
      updates.status = req.body.status;
    }
    if (canManage) {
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
    }
    const merged = { ...current, ...updates };
    const people = peopleFor(scope, merged.projectId, ownerEmail, sourceParticipants(scope, current));
    if (updates.owner !== undefined) assertAssignableOwner(updates.owner, people.allowed, Boolean(merged.projectId));
    await tasksDb.updateOne({ id: current.id }, { $set: updates });
    notifyTaskChange(req, current, merged, people);
    res.json(cleanPublicRecord({ ...current, ...updates }, ownerEmail, ownedProjectIds));
  }));

  router.patch("/events/:id", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const scope = await getUserAccessScope(ownerEmail);
    const { accessibleProjectIds, ownedProjectIds } = scope;
    const eventsDb = await eventsCollection();
    const scoped = await queryScopedRows(eventsDb, ownerEmail, scope, { start: 1 }, 500);
    const current = scoped.find((e) => e.id === req.params.id);
    if (!current) throw new ActionError(404, "Event not found.");
    if (!isRowManager(current, ownerEmail, ownedProjectIds)) {
      throw new ActionError(403, "Only the host can cancel or modify this scheduled event.");
    }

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
    await eventsDb.updateOne({ id: current.id }, { $set: updates });
    notifyEventChange(req, current, { ...current, ...updates },
      peopleFor(scope, updates.projectId !== undefined ? updates.projectId : current.projectId, ownerEmail,
        sourceParticipants(scope, current)));
    res.json(cleanPublicRecord({ ...current, ...updates }, ownerEmail, ownedProjectIds));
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
    const scope = await getUserAccessScope(ownerEmail);
    const requestedProjectId = req.body?.projectId ? String(req.body.projectId).trim() : "";
    const resolvedProjectId = requestedProjectId && scope.accessibleProjectIds.has(requestedProjectId)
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
    res.status(201).json(cleanPublicRecord(record, ownerEmail, scope.ownedProjectIds));
  }));

  return router;
}
