import express from "express";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MediaError } from "./jobs.js";
import { createMediaTrash } from "./trash.js";
import {sendMediaResults} from "./resultsZip.js";
import { listAccessibleProjects } from "../data/projects.js";
import { getMeetingParticipants } from "../data/meets.js";

/** Stored meeting fields the AI context needs besides name + purpose (agenda, length, output language). */
export const meetingFieldsFor = (meetDoc) => meetDoc ? {
  agenda: meetDoc.agenda || [],
  durationMinutes: meetDoc.durationMinutes ?? null,
  ...(meetDoc.outputLanguage ? { outputLanguage: meetDoc.outputLanguage } : {}),
} : {};

const EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".wav", ".mp3", ".m4a", ".ogg", ".flac"]);
const BUSY = new Set(["queued", "preparing", "transcribing", "analyzing", "uploading_tracks"]);
const TZ_ISO_RE = /(?:Z|[+-]\d{2}:\d{2})$/;
const EMAIL_EXTRACT_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

export function extractMediaEmails(values = []) {
  const out = new Set();
  const items = Array.isArray(values) ? values : [values];
  for (const item of items) {
    if (!item) continue;
    const matches = String(item).match(EMAIL_EXTRACT_RE) || [];
    for (const m of matches) out.add(m.toLowerCase());
  }
  return out;
}

export function canUserViewMedia(document, email, accessibleProjectIds = new Set()) {
  if (!document || !email) return false;
  const emailLower = String(email).trim().toLowerCase();
  if (!emailLower) return false;
  if (String(document.ownerEmail || "").trim().toLowerCase() === emailLower) return true;
  if (document.projectId && accessibleProjectIds.has(document.projectId)) return true;
  const participantSet = extractMediaEmails([
    ...(document.participantEmails || []),
    ...(document.participants || []),
  ]);
  return participantSet.has(emailLower);
}

export function isUserMediaHost(document, email, ownedProjectIds = new Set()) {
  if (!document || !email) return false;
  const emailLower = String(email).trim().toLowerCase();
  if (String(document.ownerEmail || "").trim().toLowerCase() === emailLower) return true;
  if (document.projectId && ownedProjectIds.has(document.projectId)) return true;
  return false;
}

function parseMeetingStartedAt(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const text = String(raw).trim();
  if (!TZ_ISO_RE.test(text) || Number.isNaN(Date.parse(text))) {
    throw new MediaError(400, "Meeting start time must be a valid ISO-8601 timestamp with timezone offset.");
  }
  return text;
}

function parseExpectedSpeakers(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "" || String(raw) === "0") return null;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 12) {
    throw new MediaError(400, "Expected speaker count must be an integer between 1 and 12.");
  }
  return parsed;
}

function parseParticipants(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean).slice(0, 20);
  }
  const text = String(raw).trim();
  if (!text) return [];
  if (text.startsWith("[")) {
    try {
      const arr = JSON.parse(text);
      if (Array.isArray(arr)) {
        return arr.map((item) => String(item).trim()).filter(Boolean).slice(0, 20);
      }
    } catch {
      /* treat as comma-separated text */
    }
  }
  return text.split(",").map((item) => item.trim()).filter(Boolean).slice(0, 20);
}

export function mediaRouter({
  jobs,
  collection,
  projectsCollection = null,
  usersCollection = null,
  meetsCollection = null,
  maxBytes = 2 * 1024 ** 3,
  loadWorkspaceContext = async () => ({ tasks: [], events: [] }),
  trash = createMediaTrash({ jobs, collection }),
}) {
  const router = express.Router();
  const configuringRetries = new Set();
  router.use((req, res, next) => {
    if (!req.session?.user?.emailId) return res.status(403).json({ msg: "Please sign in to upload or view media." });
    next();
  });
  const route = (handler) => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (!res.headersSent) res.status(error.status || 503).json({
        msg: error instanceof MediaError ? error.message : "Media service is temporarily unavailable. Please try again.",
      });
    }
  };

  // Meeting name + purpose (or the upload's agenda note) for the AI context.
  const meetingForDocument = async (document, agendaNote) => {
    let meetDoc = null;
    if (document.meetId && meetsCollection) {
      meetDoc = await (await meetsCollection()).findOne({ meetId: document.meetId }).catch(() => null);
    }
    return {
      meetId: document.meetId || null,
      name: meetDoc?.name || document.title || "",
      purpose: meetDoc?.purpose || agendaNote || "",
      ...meetingFieldsFor(meetDoc),
    };
  };

  const getProjectScopes = async (email) => {
    if (!projectsCollection) return { accessibleIds: new Set(), ownedIds: new Set() };
    const emailLower = String(email || "").trim().toLowerCase();
    const list = await listAccessibleProjects(email, { projectsCollection, usersCollection }).catch(() => []);
    const accessibleIds = new Set(list.map((p) => p.id));
    const ownedIds = new Set(
      list
        .filter((p) => String(p.ownerEmail || "").trim().toLowerCase() === emailLower)
        .map((p) => p.id),
    );
    return { accessibleIds, ownedIds };
  };

  async function meetingReadAllowed(doc,email){
    if(!meetsCollection)return !doc.meetId;
    const db=await meetsCollection();
    const meeting=doc.meetId?await db.findOne({meetId:doc.meetId}):await db.findOne({latestMediaId:doc.id});
    if(!meeting)return !doc.meetId;
    return meeting.owner?.emailId===email||meeting.moderators?.includes(email)===true;
  }
  const ownedById = async (req, id, { requireHost = false, includeDeleted = false } = {}) => {
    jobs.directory(id);
    const email = req.session.user.emailId;
    const db = await collection();
    const { accessibleIds, ownedIds } = await getProjectScopes(email);
    let document = await db.findOne({ id, ownerEmail: email });
    if (!document) {
      const candidate = await db.findOne({ id });
      if (candidate && canUserViewMedia(candidate, email, accessibleIds)) {
        document = candidate;
      }
    }
    if(document&&!await meetingReadAllowed(document,email))document=null;
    if (document?.deletedAt && !includeDeleted) document = null;
    if (!document) throw new MediaError(404, "Media not found.");
    const isHost = isUserMediaHost(document, email, ownedIds);
    if (requireHost && !isHost) {
      throw new MediaError(403, "Only the meeting host can modify or re-analyze this recording.");
    }
    return { db, document, accessibleIds, ownedIds, isHost };
  };
  const owned = (req, options) => ownedById(req, req.params.id, options);

  const trashIds = (body) => {
    const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.map(String))] : [];
    if (!ids.length || ids.length > 100) throw new MediaError(400, "Select between 1 and 100 media items.");
    return ids;
  };

  router.get("/limits", route(async (_, res) => res.json({ maxBytes })));

  // Soft delete (owner/host only): hidden now, purged after the undo window.
  router.post("/trash", route(async (req, res) => {
    const ids = trashIds(req.body);
    for (const id of ids) await ownedById(req, id, { requireHost: true });
    const { undoUntil } = await trash.trash(ids);
    res.json({ ids, undoUntil, undoWindowMs: trash.undoWindowMs });
  }));

  router.post("/restore", route(async (req, res) => {
    const ids = trashIds(req.body);
    for (const id of ids) await ownedById(req, id, { requireHost: true, includeDeleted: true });
    const restored = await trash.restore(ids);
    if (restored.length < ids.length) throw new MediaError(410, "The undo window has passed; the media was deleted.");
    res.json({ ids: restored });
  }));

  router.post("/uploads", route(async (req, res) => {
    jobs.assertAvailable();
    let name;
    try { name = decodeURIComponent(req.headers["x-file-name"] || ""); }
    catch { throw new MediaError(400, "Invalid file name."); }
    const extension = path.extname(name).toLowerCase();
    if (!EXTENSIONS.has(extension)) throw new MediaError(415, "Unsupported media format.");
    const length = Number(req.headers["content-length"]);
    if (length > maxBytes) throw new MediaError(413, "File exceeds the configured upload size limit.");
    const profile = req.query.profile || "deep";
    if (!["fast", "deep"].includes(profile)) throw new MediaError(400, "Invalid Gemini profile.");
    const meetingStartedAt = parseMeetingStartedAt(req.query.meeting_started_at);
    const expectedSpeakers = parseExpectedSpeakers(req.query.expected_speakers);
    const participants = parseParticipants(req.query.participants);
    const agendaNote = req.query.agenda_note ? String(req.query.agenda_note).trim().slice(0, 1000) : null;
    const deferEnqueue = req.query.defer_enqueue === "true";

    const ownerEmail = req.session.user.emailId;
    const { accessibleIds } = await getProjectScopes(ownerEmail);
    const rawProjectId = req.query.project_id ? String(req.query.project_id).trim() : "";
    let projectId = rawProjectId && accessibleIds.has(rawProjectId) ? rawProjectId : null;

    const rawMeetId = req.query.meet_id ? String(req.query.meet_id).trim() : "";
    let meetId = null;
    let meetDoc = null;
    let meetingRoomEmails = [];
    if (rawMeetId) {
      if (!/^[a-f0-9-]{36}$/i.test(rawMeetId) || !meetsCollection) throw new MediaError(400,'Unknown meeting');
      try {
        const meetsDb = await meetsCollection();
        meetDoc = await meetsDb.findOne({ meetId: rawMeetId });
        if (!meetDoc || meetDoc.deletedAt) throw new MediaError(404,'Meeting unavailable');
        if (meetDoc.captureMode === 'MULTITRACK') throw new MediaError(409,'Meeting requires multi-track capture');
        if (meetDoc.owner?.emailId !== ownerEmail) throw new MediaError(403,'Meeting host required');
        if (meetDoc) {
          meetId = rawMeetId;
          meetingRoomEmails = getMeetingParticipants(meetDoc);
          if (!projectId && meetDoc.projectId && accessibleIds.has(meetDoc.projectId)) {
            projectId = meetDoc.projectId;
          }
        }
      } catch (error) {
        throw error;
      }
    }

    const participantEmails = [
      ...extractMediaEmails([ownerEmail, ...participants, ...meetingRoomEmails]),
    ];

    const db = await collection();
    const id = randomUUID();
    const sourceFile = `source${extension}`;
    const directory = jobs.directory(id);
    fs.mkdirSync(directory);
    let sizeBytes = 0;
    try {
      const budget = new Transform({ transform(chunk, _, callback) {
        sizeBytes += chunk.length;
        callback(sizeBytes > maxBytes ? new MediaError(413, "File exceeds the configured upload size limit.") : null, chunk);
      } });
      await pipeline(req, budget, fs.createWriteStream(path.join(directory, sourceFile), { flags: "wx" }));
      if (!sizeBytes) throw new MediaError(400, "Uploaded file is empty.");
      const invokeLlm = req.query.invoke_llm === "true";
      const workspaceContext = invokeLlm
        ? await loadWorkspaceContext(ownerEmail, {
          projectId,
          participants,
          meeting: { meetId, name: meetDoc?.name || String(req.query.title || name), purpose: meetDoc?.purpose || agendaNote || "", ...meetingFieldsFor(meetDoc) },
        })
        : undefined;
      const title = String(req.query.title || name).slice(0, 200);
      const document = {
        id,
        sourceFile,
        ownerEmail,
        projectId,
        meetId,
        title,
        kind: [".mp4", ".webm", ".mov"].includes(extension) ? "video" : "audio",
        sizeBytes,
        uploadedAt: new Date().toISOString(),
        profile,
        invokeLlm,
        meetingStartedAt,
        expectedSpeakers,
        participants,
        participantEmails,
        agendaNote,
        speakerTracks: [],
      };
      jobs.write(id, "request.json", {
        sourceFile,
        title,
        projectId,
        meetId,
        invokeLlm,
        profile,
        meetingStartedAt,
        expectedSpeakers,
        participants,
        agendaNote,
        speakerTracks: [],
        workspaceContext,
      });
      await db.insertOne(document);
      if (meetId && meetsCollection) {
        try {
          const meetsDb = await meetsCollection();
          await meetsDb.updateOne({ meetId }, { $set: { latestMediaId: id } });
        } catch {
          /* ignore optional meet back-reference update */
        }
      }
      if (deferEnqueue) {
        jobs.write(id, "status.json", { status: "uploading_tracks", pid: null });
      } else {
        jobs.enqueue(id);
      }
      res.status(202).json(jobs.view(document, true, { viewerEmail: ownerEmail, isHost: true }));
    } catch (error) {
      await db.deleteOne({ id, ownerEmail });
      jobs.remove(id);
      throw error;
    }
  }));

  router.post("/:id/speaker-track", route(async (req, res) => {
    const { db, document } = await owned(req, { requireHost: true });
    if (jobs.state(document.id).status !== "uploading_tracks") {
      throw new MediaError(409, "Speaker tracks can only be attached before finalizing the upload.");
    }
    const existingTracks = document.speakerTracks || [];
    if (existingTracks.length >= 24) {
      throw new MediaError(400, "Maximum of 24 isolated speaker tracks per recording.");
    }
    let name;
    try { name = decodeURIComponent(req.headers["x-file-name"] || "track.webm"); }
    catch { throw new MediaError(400, "Invalid speaker track file name."); }
    const extension = path.extname(name).toLowerCase() || ".webm";
    if (!EXTENSIONS.has(extension)) throw new MediaError(415, "Unsupported speaker track format.");
    const speakerId = String(req.query.speaker_id || `Speaker ${existingTracks.length + 1}`).trim().slice(0, 160);
    const offsetMs = Math.max(0, Math.trunc(Number(req.query.offset_ms || 0) || 0));

    const trackIndex = existingTracks.length;
    const trackFile = `track_${trackIndex}${extension}`;
    const directory = jobs.directory(document.id);
    let sizeBytes = 0;
    const budget = new Transform({ transform(chunk, _, callback) {
      sizeBytes += chunk.length;
      callback(sizeBytes > maxBytes ? new MediaError(413, "Speaker track exceeds the upload size limit.") : null, chunk);
    } });
    await pipeline(req, budget, fs.createWriteStream(path.join(directory, trackFile), { flags: "wx" }));
    if (!sizeBytes) {
      fs.rmSync(path.join(directory, trackFile), { force: true });
      throw new MediaError(400, "Speaker track file is empty.");
    }

    const updatedTracks = [...existingTracks, { file: trackFile, speakerId, offsetMs }];
    const mergedEmails = [
      ...extractMediaEmails([
        ...(document.participantEmails || []),
        ...(document.participants || []),
        speakerId,
      ]),
    ];
    const currentRequest = jobs.read(document.id, "request.json") || {};
    jobs.write(document.id, "request.json", {
      ...currentRequest,
      speakerTracks: updatedTracks,
    });
    await db.updateOne(
      { id: document.id },
      {
        $set: {
          speakerTracks: updatedTracks,
          participantEmails: mergedEmails,
          speakerAttributionMode: "isolated_tracks",
        },
      },
    );
    res.status(201).json({ attached: updatedTracks.length, track: { speakerId, offsetMs } });
  }));

  router.post("/:id/finalize", route(async (req, res) => {
    const { document, isHost } = await owned(req, { requireHost: true });
    if (jobs.state(document.id).status !== "uploading_tracks") {
      throw new MediaError(409, "Upload is already finalized or processing.");
    }
    jobs.enqueue(document.id);
    res.status(202).json(jobs.view(document, true, { viewerEmail: req.session.user.emailId, isHost }));
  }));

  router.get("/", route(async (req, res) => {
    const email = req.session.user.emailId;
    const emailLower = email.toLowerCase();
    const db = await collection();
    const { accessibleIds, ownedIds } = await getProjectScopes(email);

    const ownedDocs = await db.find({ ownerEmail: email }).sort({ uploadedAt: -1 }).limit(60).toArray();
    const byId = new Map(ownedDocs.map((d) => [d.id, d]));

    try {
      const orClauses = [
        { participantEmails: emailLower },
        { participants: email },
        { participants: emailLower },
      ];
      if (accessibleIds.size > 0) {
        orClauses.push({ projectId: { $in: [...accessibleIds] } });
      }
      const sharedDocs = await db.find({ $or: orClauses }).sort({ uploadedAt: -1 }).limit(60).toArray();
      for (const doc of sharedDocs) {
        if (canUserViewMedia(doc, email, accessibleIds)) {
          byId.set(doc.id, doc);
        }
      }
    } catch {
      /* Fallback if custom test mock does not support $or */
    }

    for (const doc of byId.values()) {
      if(!await meetingReadAllowed(doc,email))byId.delete(doc.id);
    }
    const merged = [...byId.values()]
      .filter((document) => !document.deletedAt)
      .sort((a, b) => String(b.uploadedAt || "").localeCompare(String(a.uploadedAt || "")))
      .slice(0, 60);

    res.json(
      merged.map((document) =>
        jobs.view(document, false, {
          viewerEmail: email,
          isHost: isUserMediaHost(document, email, ownedIds),
        }),
      ),
    );
  }));

  router.get("/:id/export.zip",route(async(req,res)=>{
    const {document}=await owned(req,{requireHost:true});
    const state=jobs.state(document.id);
    if(!['ready','failed'].includes(state.status))throw new MediaError(409,'Wait for processing to finish.');
    await sendMediaResults(res,jobs,document,state);
  }));

  router.get("/:id/content", route(async (req, res) => {
    const { document } = await owned(req);
    res.set("Cache-Control", "private, no-store");
    const content = jobs.playbackFile(document);
    res.sendFile(content, (error) => {
      if (error && !res.headersSent) res.status(404).end();
    });
  }));

  router.get("/:id", route(async (req, res) => {
    const { document, isHost } = await owned(req);
    res.set("Cache-Control", "no-store").json(
      jobs.view(document, true, { viewerEmail: req.session.user.emailId, isHost }),
    );
  }));

  router.patch("/:id", route(async (req, res) => {
    const { db, document, accessibleIds, isHost } = await owned(req, { requireHost: true });
    const updates = {};
    if (req.body?.title !== undefined && String(req.body.title).trim()) {
      updates.title = String(req.body.title).trim().slice(0, 200);
    }
    if (req.body?.projectId !== undefined) {
      const pid = req.body.projectId ? String(req.body.projectId).trim() : "";
      updates.projectId = pid && accessibleIds.has(pid) ? pid : null;
    }
    if (Object.keys(updates).length) {
      await db.updateOne({ id: document.id }, { $set: updates });
    }
    res.json(jobs.view({ ...document, ...updates }, true, { viewerEmail: req.session.user.emailId, isHost }));
  }));

  router.post("/:id/retry", route(async (req, res) => {
    const { db, document, accessibleIds, isHost } = await owned(req, { requireHost: true });
    if (configuringRetries.has(document.id)) throw new MediaError(409, "A retry is already being prepared.");
    configuringRetries.add(document.id);
    try {
      if (BUSY.has(jobs.state(document.id).status)) throw new MediaError(409, "Media is currently being processed.");
      jobs.assertAvailable(document.id);
      const profile = req.body.profile || document.profile || "deep";
      if (!["fast", "deep"].includes(profile)) throw new MediaError(400, "Invalid Gemini profile.");
      const analysisOnly = req.body.analysisOnly === true;
      if (analysisOnly && !jobs.read(document.id, "result.json")?.transcripts?.length) throw new MediaError(409, "A transcript is required before running AI analysis.");

      const meetingStartedAt = req.body.meetingStartedAt !== undefined
        ? parseMeetingStartedAt(req.body.meetingStartedAt)
        : (document.meetingStartedAt || null);
      const expectedSpeakers = req.body.expectedSpeakers !== undefined
        ? parseExpectedSpeakers(req.body.expectedSpeakers)
        : (document.expectedSpeakers ?? null);
      const participants = req.body.participants !== undefined
        ? parseParticipants(req.body.participants)
        : (document.participants || []);
      const participantEmails = [
        ...extractMediaEmails([
          document.ownerEmail,
          ...(document.participantEmails || []),
          ...participants,
        ]),
      ];
      const agendaNote = req.body.agendaNote !== undefined
        ? (req.body.agendaNote ? String(req.body.agendaNote).trim().slice(0, 1000) : null)
        : (document.agendaNote || null);
      const projectId = req.body.projectId !== undefined
        ? (req.body.projectId && accessibleIds.has(String(req.body.projectId).trim())
          ? String(req.body.projectId).trim()
          : null)
        : (document.projectId || null);

      const invokeLlm = analysisOnly || document.invokeLlm;
      const workspaceContext = invokeLlm
        ? await loadWorkspaceContext(req.session.user.emailId, {
          projectId,
          participants,
          meeting: await meetingForDocument(document, agendaNote),
        })
        : undefined;
      const existingRequest = jobs.read(document.id, "request.json") || {};

      await db.updateOne(
        { id: document.id },
        {
          $set: {
            profile,
            invokeLlm,
            projectId,
            meetingStartedAt,
            expectedSpeakers,
            participants,
            participantEmails,
            agendaNote,
          },
        },
      );
      jobs.write(document.id, "request.json", {
        ...existingRequest,
        sourceFile: document.sourceFile,
        title: document.title,
        projectId,
        meetId: document.meetId || null,
        invokeLlm,
        profile,
        meetingStartedAt,
        expectedSpeakers,
        participants,
        agendaNote,
        speakerTracks: document.speakerTracks || existingRequest.speakerTracks || [],
        workspaceContext,
      });
      jobs.enqueue(document.id, analysisOnly);
      res.status(202).json(
        jobs.view(
          {
            ...document,
            profile,
            invokeLlm,
            projectId,
            meetingStartedAt,
            expectedSpeakers,
            participants,
            participantEmails,
            agendaNote,
          },
          true,
          { viewerEmail: req.session.user.emailId, isHost },
        ),
      );
    } finally {
      configuringRetries.delete(document.id);
    }
  }));

  return router;
}
