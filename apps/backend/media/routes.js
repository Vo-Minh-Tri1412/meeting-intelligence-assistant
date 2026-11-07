import express from "express";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MediaError } from "./jobs.js";
import { listAccessibleProjects } from "../data/projects.js";

const EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".wav", ".mp3", ".m4a", ".ogg", ".flac"]);
const BUSY = new Set(["queued", "preparing", "transcribing", "analyzing", "uploading_tracks"]);
const TZ_ISO_RE = /(?:Z|[+-]\d{2}:\d{2})$/;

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
  maxBytes = 2 * 1024 ** 3,
  loadWorkspaceContext = async () => ({ tasks: [], events: [] }),
}) {
  const router = express.Router();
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

  const getAccessibleProjectIds = async (email) => {
    if (!projectsCollection) return new Set();
    const list = await listAccessibleProjects(email, { projectsCollection, usersCollection }).catch(() => []);
    return new Set(list.map((p) => p.id));
  };

  const owned = async (req) => {
    jobs.directory(req.params.id);
    const email = req.session.user.emailId;
    const db = await collection();
    const accessibleIds = await getAccessibleProjectIds(email);
    let document = await db.findOne({ id: req.params.id, ownerEmail: email });
    if (!document && accessibleIds.size > 0) {
      const candidate = await db.findOne({ id: req.params.id });
      if (candidate?.projectId && accessibleIds.has(candidate.projectId)) {
        document = candidate;
      }
    }
    if (!document) throw new MediaError(404, "Media not found.");
    return { db, document, accessibleIds };
  };

  router.get("/limits", route(async (_, res) => res.json({ maxBytes })));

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

    const accessibleIds = await getAccessibleProjectIds(req.session.user.emailId);
    const rawProjectId = req.query.project_id ? String(req.query.project_id).trim() : "";
    const projectId = rawProjectId && accessibleIds.has(rawProjectId) ? rawProjectId : null;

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
        ? await loadWorkspaceContext(req.session.user.emailId, { projectId, participants })
        : undefined;
      const title = String(req.query.title || name).slice(0, 200);
      const document = {
        id,
        sourceFile,
        ownerEmail: req.session.user.emailId,
        projectId,
        title,
        kind: [".mp4", ".webm", ".mov"].includes(extension) ? "video" : "audio",
        sizeBytes,
        uploadedAt: new Date().toISOString(),
        profile,
        invokeLlm,
        meetingStartedAt,
        expectedSpeakers,
        participants,
        agendaNote,
        speakerTracks: [],
      };
      jobs.write(id, "request.json", {
        sourceFile,
        title,
        projectId,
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
      if (deferEnqueue) {
        jobs.write(id, "status.json", { status: "uploading_tracks", pid: null });
      } else {
        jobs.enqueue(id);
      }
      res.status(202).json(jobs.view(document));
    } catch (error) {
      await db.deleteOne({ id, ownerEmail: req.session.user.emailId });
      jobs.remove(id);
      throw error;
    }
  }));

  router.post("/:id/speaker-track", route(async (req, res) => {
    const { db, document } = await owned(req);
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
    const currentRequest = jobs.read(document.id, "request.json") || {};
    jobs.write(document.id, "request.json", {
      ...currentRequest,
      speakerTracks: updatedTracks,
    });
    await db.updateOne(
      { id: document.id },
      { $set: { speakerTracks: updatedTracks, speakerAttributionMode: "isolated_tracks" } },
    );
    res.status(201).json({ attached: updatedTracks.length, track: { speakerId, offsetMs } });
  }));

  router.post("/:id/finalize", route(async (req, res) => {
    const { document } = await owned(req);
    if (jobs.state(document.id).status !== "uploading_tracks") {
      throw new MediaError(409, "Upload is already finalized or processing.");
    }
    jobs.enqueue(document.id);
    res.status(202).json(jobs.view(document));
  }));

  router.get("/", route(async (req, res) => {
    const email = req.session.user.emailId;
    const db = await collection();
    const accessibleIds = await getAccessibleProjectIds(email);
    const query = accessibleIds.size > 0
      ? { $or: [{ ownerEmail: email }, { projectId: { $in: [...accessibleIds] } }] }
      : { ownerEmail: email };
    const documents = await db.find(query).sort({ uploadedAt: -1 }).limit(60).toArray();
    res.json(documents.map((document) => jobs.view(document, false)));
  }));

  router.get("/:id/content", route(async (req, res) => {
    const { document } = await owned(req);
    res.set("Cache-Control", "private, no-store");
    res.sendFile(path.join(jobs.directory(document.id), document.sourceFile), (error) => {
      if (error && !res.headersSent) res.status(404).end();
    });
  }));

  router.get("/:id", route(async (req, res) => {
    const { document } = await owned(req);
    res.set("Cache-Control", "no-store").json(jobs.view(document));
  }));

  router.patch("/:id", route(async (req, res) => {
    const { db, document, accessibleIds } = await owned(req);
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
    res.json(jobs.view({ ...document, ...updates }));
  }));

  router.post("/:id/retry", route(async (req, res) => {
    const { db, document, accessibleIds } = await owned(req);
    if (BUSY.has(jobs.state(document.id).status)) throw new MediaError(409, "Media is currently being processed.");
    jobs.assertAvailable(document.id);
    const profile = req.body.profile || document.profile || "deep";
    if (!["fast", "deep"].includes(profile)) throw new MediaError(400, "Invalid Gemini profile.");
    const analysisOnly = req.body.analysisOnly === true;
    if (analysisOnly && !jobs.read(document.id, "result.json")) throw new MediaError(409, "A transcript is required before running AI analysis.");

    const meetingStartedAt = req.body.meetingStartedAt !== undefined
      ? parseMeetingStartedAt(req.body.meetingStartedAt)
      : (document.meetingStartedAt || null);
    const expectedSpeakers = req.body.expectedSpeakers !== undefined
      ? parseExpectedSpeakers(req.body.expectedSpeakers)
      : (document.expectedSpeakers ?? null);
    const participants = req.body.participants !== undefined
      ? parseParticipants(req.body.participants)
      : (document.participants || []);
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
      ? await loadWorkspaceContext(req.session.user.emailId, { projectId, participants })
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
          agendaNote,
        },
      },
    );
    jobs.write(document.id, "request.json", {
      ...existingRequest,
      sourceFile: document.sourceFile,
      title: document.title,
      projectId,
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
      jobs.view({
        ...document,
        profile,
        invokeLlm,
        projectId,
        meetingStartedAt,
        expectedSpeakers,
        participants,
        agendaNote,
      }),
    );
  }));

  return router;
}
