import { installMultiTrack } from './multitrack/service.js';
import { createDailyMedia } from './multitrack/dailyMedia.js';
import express from "express";
import { registerMeetingHandlers } from "./websocket/meetingHandlers.js";
import { getStoredMeetId, normalizeMeetingEmail, updateStoredMeetInfo } from "./data/meets.js";
import configRoutes from "./routes/index.js";
import cors from "cors";
import { Server } from "socket.io";
import { createServer } from "http";
import authorizeUser from "./websocket/socketController.js";
import { createSessionRefresh } from "./websocket/sessionRefresh.js";
import sessionMiddleware from "./middleware/sessionMiddleware.js";
import { httpCorsConfig, liveAnalysisConfig, liveAudioConfig } from "./config/settings.js";
import { createAudioRelay } from "./websocket/audioHandlers.js";
import "dotenv/config.js";
import { multiTrackCaptureEnabled } from "./data/meets.js";
import { createMeetingTrash, meetingTrashRouter } from "./meetings/trash.js";
import { createMeetingOutcome } from "./meetings/outcome.js";
import { createSoftDelete } from "./data/softDelete.js";
import { savedAccountsRouter } from "./accounts/savedAccounts.js";
import { accountTokens } from "./accounts/defaultTokens.js";
import { getUser } from "./data/users.js";
import { actionsRouter, buildWorkspaceContext, defaultPythonRunner, findOverlaps, meetingContextFor } from "./actions/routes.js";
import { createProjectTrash, projectsRouter } from "./projects/routes.js";
import { createProjectDocumentStore } from "./projects/documentStore.js";
import { projectDocumentsRouter } from "./projects/documentRoutes.js";
import { buildMemberDirectory, canAccessProject, listAccessibleProjects } from "./data/projects.js";
import {
  users, meets, tasks, events, transcriptRuns, projects, liveProposals, liveRuns, liveInsights,
  notifications, chatMessages, chatReads,
} from "./config/mongoCollections.js";
import { createNotifier, notificationsRouter, safeNotify, userRoom } from "./notifications/service.js";
import { chatRouter, createChat } from "./chat/service.js";
import { createLiveAnalyzer } from "./live/analyzer.js";
import { createRouterWorker } from "./live/routerWorker.js";
import { createLiveStore } from "./live/store.js";
import { createInferenceQueue } from "./live/inferenceQueue.js";
import { fixtureModeEnabled } from "./config/fixtureMode.js";
import { createInsightsStore } from "./live/insightsStore.js";
import { registerLiveHandlers } from "./live/socketHandlers.js";
import { liveRouter } from "./live/routes.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (fixtureModeEnabled() && process.env.NODE_ENV === "production") {
  throw new Error("Fixture mode is unavailable in production.");
}
const app = express();
app.set("trust proxy", 1);
// Avatar uploads carry a small base64 image; everything else keeps the default 100 kB limit.
app.use("/user/avatar", express.json({ limit: "300kb" }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

let httpServer = createServer(app);
let io = new Server(httpServer, { cors: httpCorsConfig });
const notifier = createNotifier({ collection: notifications, io });
app.locals.notifier = notifier;
const chat = createChat({
  messagesCollection: chatMessages,
  readsCollection: chatReads,
  projectsCollection: projects,
  usersCollection: users,
  io,
  loadMeeting: getStoredMeetId,
});
const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const meetingInsightsEnabled = process.env.LIVE_MEETING_INSIGHTS_ENABLED === "true";
const transcriptWorker = defaultPythonRunner({ projectRoot });
const runInference = meetingInsightsEnabled
  ? createInferenceQueue(transcriptWorker)
  : createInferenceQueue(transcriptWorker, { concurrency: 2 });
const projectDocuments = createProjectDocumentStore(fixtureModeEnabled()
  ? ":memory:" : path.join(projectRoot, "runtime", "documents", "projects.sqlite3"));
const extractProjectDocument = createInferenceQueue(defaultPythonRunner({
  projectRoot, module: "meeting_api.document_extract", timeoutMs: 20_000, jobName: "Document extraction",
}), { concurrency: 1, capacity: 3 });
const loadProject = async (id) => (await projects()).findOne({ id, deletedAt: null });
async function loadSharedMeetingContext(record, { history: includeHistory = true } = {}) {
  const participants = record?.participants || [];
  const meeting = meetingContextFor(record) || { title: record?.name || null };
  const base = { meeting, tasks: [], events: [] };
  if (participants.length) base.participant_directory = await buildMemberDirectory(participants, [], users);
  if (!record?.projectId || !participants.length) return base;
  const project = await (await projects()).findOne({ id: record.projectId, deletedAt: null });
  if (!project || !participants.every((email) => canAccessProject(project, email))) return base;
  const context = await buildWorkspaceContext(record.owner.emailId, tasks, events, {
    projectId: project.id, meeting: record, participants,
    projectsCollection: projects, usersCollection: users,
  });
  if (!context.project) return base;
  if (!includeHistory) {
    context.project.recent_meeting_summaries = [];
    return context;
  }
  const earlier = await (await meets()).find({ projectId: project.id, deletedAt: null })
    .sort({ createdAt: -1 }).limit(12).toArray();
  const eligible = earlier.filter((row) => row.meetId !== record.meetId
    && participants.every((email) => row.participants?.includes(email)));
  if (eligible.length) {
    const recaps = await (await liveInsights()).find({ _id: { $in: eligible.map((row) => row.meetId) } }).toArray();
    const recapById = new Map(recaps.map(({ meetingId, recap }) => [meetingId, recap]));
    const history = eligible.flatMap((row) => {
      const recap = recapById.get(row.meetId);
      const summary = recap?.topics?.filter(({ sources }) => sources?.length)
        .map(({ title, summary }) => `${title}: ${summary}`).join("\n");
      return summary ? [{
        media_id: `meeting:${row.meetId}`, title: row.name, meeting_started_at: row.createdAt,
        summary: summary.slice(0, 2500), partial: recap.partial,
      }] : [];
    });
    context.project.recent_meeting_summaries.push(...history);
  }
  return context;
}
const meetingTrash = createMeetingTrash({ collection: meets, liveProposals, liveRuns, liveInsights });
meetingTrash.sweep().catch(() => { /* retried on the next start */ });
const taskTrash = createSoftDelete({ collection: tasks, idField: "id" });
taskTrash.sweep().catch(() => { /* retried on the next start */ });
const projectTrash = createProjectTrash({ collection: projects,
  purgeDocuments: projectDocuments.purgeProject,
  linkedCollections: { meets, tasks, events } });
projectTrash.sweep().catch(() => { /* retried on the next start */ });

// Live LLM proposals during a meeting (see live/analyzer.js).
const routerWorker = liveAnalysisConfig.routerMode === "off" ? null : createRouterWorker({
  projectRoot,
  bundle: liveAnalysisConfig.routerBundle,
  executable: liveAnalysisConfig.routerExecutable,
});
if (routerWorker) process.once("exit", routerWorker.close);
const profilePrefix = liveAnalysisConfig.profile === "deep" ? "DEEP" : "FAST";
const liveProvider = process.env[profilePrefix + "_LLM_PROVIDER"] || "gemini";
const sharedKey = liveProvider === "deepseek" ? "DEEPSEEK_API_KEY" : "GEMINI_API_KEY";
const liveAnalyzer = createLiveAnalyzer({
  io,
  store: createLiveStore({ proposalsCollection: liveProposals, runsCollection: liveRuns }),
  runJob: runInference,
  loadMeeting: getStoredMeetId,
  loadContext: (_hostEmail, meeting) => loadSharedMeetingContext(meeting, { history: false }),
  findOverlaps,
  profile: liveAnalysisConfig.profile,
  pendingContextEnabled: liveAnalysisConfig.pendingContextEnabled,
  verifyApplied: verifyLiveApplied,
  llmConfigured: Boolean(process.env[profilePrefix + "_LLM_API_KEY"]?.trim() || process.env[sharedKey]?.trim()),
  router: routerWorker?.predict,
  routerMode: liveAnalysisConfig.routerMode,
  defaultIntervalMs: liveAnalysisConfig.intervalMs,
  autoByDefault: liveAnalysisConfig.autoByDefault,
});
async function verifyLiveApplied(proposalId) {
  for (const [kind, collection] of [["task", tasks], ["event", events]]) {
    const row = await (await collection()).findOne({ appliedProposalIds: { $in: [proposalId] } });
    if (row) return { kind, id: row.id };
  }
  return null;
}
const liveAudioRelay = createAudioRelay(io, liveAudioConfig, {
  onTranscript: (meetingId, event) => liveAnalyzer.onTranscript(meetingId, event),
});

app.use(cors(httpCorsConfig));

app.use(sessionMiddleware);

io.engine.use(sessionMiddleware);
io.use(authorizeUser);

app.use((req, res, next) => {
  req.io = io;
  return next();
});

const frontendDist = path.join(projectRoot, "apps", "frontend", "dist");
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist, { index: false }));
}

// Serve SPA index.html when browser navigates directly to the /projects HTML route
app.get("/projects", (req, res, next) => {
  const indexHtml = path.join(frontendDist, "index.html");
  if ((req.headers.accept || "").includes("text/html") && fs.existsSync(indexHtml)) {
    return res.sendFile(indexHtml);
  }
  return next();
});

app.use("/api/projects", projectDocumentsRouter({
  loadProject, store: projectDocuments, extractDocument: extractProjectDocument,
}));
app.use(["/api/projects", "/projects"], projectsRouter({
  projectsCollection: projects,
  usersCollection: users,
  trash: projectTrash,
  notifier,
}));
app.use("/notifications", notificationsRouter({ notifier }));
app.use("/chat", chatRouter({ chat }));

app.use("/actions", actionsRouter({
  runTranscriptJob: runInference,
  taskTrash,
  tasksCollection: tasks,
  eventsCollection: events,
  runsCollection: transcriptRuns,
  projectsCollection: projects,
  usersCollection: users,
  projectRoot,
  loadMeeting: getStoredMeetId,
  approveLiveCard: liveAnalyzer.approve,
  notifier,
}));
app.use("/live", liveRouter({
  analyzer: liveAnalyzer,
  loadMeeting: getStoredMeetId,
  verifyApplied: verifyLiveApplied,
  async listCalendarDrafts(email) {
    const owned = await (await meets()).find({ "owner.emailId": email, deletedAt: null })
      .sort({ createdAt: -1 }).limit(150).toArray();
    const byId = new Map(owned.map((meeting) => [meeting.meetId, meeting]));
    const cards = await (await liveProposals()).find({
      meetingId: { $in: [...byId.keys()] },
      status: "pending",
      "proposal.operation": { $in: ["create_event", "update_event"] },
    }).sort({ updatedAt: -1 }).limit(150).toArray();
    return cards.filter(({ proposal }) => Date.parse(proposal.end) > Date.parse(proposal.start))
      .map(({ id, meetingId, proposal, version, needsRecheck }) => ({
        id, meetingId, proposal, version, needsRecheck, projectId: byId.get(meetingId)?.projectId || null,
      }));
  },
}));
app.use("/meeting", meetingTrashRouter({
  trash: meetingTrash,
  collection: meets,
  isActive: (meetId) =>
    (io.sockets.adapter.rooms.get(`meeting:${meetId}`)?.size || 0) > 0 ||
    (io.sockets.adapter.rooms.get(`pilot:${meetId}`)?.size || 0) > 0,
}));
app.use("/user", savedAccountsRouter({ tokens: accountTokens, getUser }));
async function claimProjectParticipant(meeting,email){
  if(!meeting?.projectId)return false;
  const col=await projects();const project=await col.findOne({id:meeting.projectId});
  if(!project||!canAccessProject(project,email))return false;
  await updateStoredMeetInfo(meeting.meetId,email);return true;
}
app.get("/meeting/:id/brief", async (req, res) => {
  const email = req.session?.user?.emailId;
  if (!email) return res.sendStatus(401);
  try {
    const record = await getStoredMeetId(req.params.id);
    if (!record || record.deletedAt || !record.participants?.includes(email)) return res.sendStatus(404);
    const context = await loadSharedMeetingContext(record);
    return res.set("Cache-Control", "no-store").json({
      purpose: record.purpose || "",
      agenda: record.agenda || [],
      durationMinutes: record.durationMinutes || null,
      projectNotes: context.project?.description || "",
      participants: (record.participants || []).map((email) => {
        const member = context.project?.members?.find((item) => item.email === email);
        return { name: context.participant_directory?.[email]?.name || member?.name || email, role: member?.role || "" };
      }),
      tasks: context.tasks.filter(({ status }) => status === "open").slice(0, 5).map(({ title, deadline }) => ({ title, deadline })),
      events: context.events.filter(({ end }) => Date.parse(end) > Date.now()).slice(0, 5)
        .map(({ title, start }) => ({ title, start })),
      history: (context.project?.recent_meeting_summaries ?? []).slice(0, 3).map(({ title, summary, partial }) => ({ title, summary, partial })),
    });
  } catch {
    return res.sendStatus(503);
  }
});
const meetingOutcome = createMeetingOutcome({ liveProposals, liveRuns, liveInsights, tasks, events });
app.get("/meeting/:id/outcome", async (req, res) => {
  const email = req.session?.user?.emailId;
  if (!email) return res.sendStatus(401);
  try {
    const record = await getStoredMeetId(req.params.id);
    const isHost = normalizeMeetingEmail(record?.owner?.emailId) === normalizeMeetingEmail(email);
    if (!record || record.deletedAt || (!isHost && !record.participants?.includes(email))) return res.sendStatus(404);
    const finalRecapJob = record.captureMode === "MULTITRACK" ? multiTrack.finalRecapStatus?.(record.meetId) : null;
    return res.set("Cache-Control", "no-store").json({ ...await meetingOutcome(record, finalRecapJob), isHost });
  } catch {
    return res.sendStatus(503);
  }
});
const meetingInsights = meetingInsightsEnabled ? {
  store: createInsightsStore(liveInsights),
  runJob: runInference,
  canReadProject: async (id, email) => canAccessProject(await loadProject(id), email),
  searchDocuments: projectDocuments.search,
  async loadContext(meetingId) {
    const record = await getStoredMeetId(meetingId);
    const context = await loadSharedMeetingContext(record);
    return {
      meeting: context.meeting,
      projectId: context.project?.id,
      project: context.project,
      workspace: { tasks: context.tasks, events: context.events },
      audience: context.project ? record.participants : undefined,
    };
  },
} : null;
const multiTrack = installMultiTrack(app, io, {
  transcriptAccess: process.env.MULTITRACK_TRANSCRIPT_ACCESS === "true",
  dailyMedia: createDailyMedia({ apiKey: process.env.DAILY_API_KEY?.trim() }),
  enabled: multiTrackCaptureEnabled(),
  groupingEnabled: !['false', '0'].includes(String(process.env.MULTITRACK_DISPLAY_GROUPING_ENABLED ?? 'true').toLowerCase()),
  liveDemoEnabled: !['false', '0'].includes(String(process.env.MULTITRACK_LIVE_DEMO_ENABLED ?? 'true').toLowerCase()),
  root: path.resolve(fileURLToPath(new URL('../../', import.meta.url))),
  getMeeting: getStoredMeetId,
  claimProjectParticipant,
  liveAnalyzer,
  meetingInsights,
  // Post-meeting batch finished: tell the host where to see the results.
  onJobStatus: (meetId, status, state) => {
    getStoredMeetId(meetId).catch(() => null).then((meeting) => safeNotify(notifier, [state.owner], {
      type: "meeting_processed",
      title: meeting?.name || "Meeting",
      projectId: meeting?.projectId || null,
      link: `/meet/${meetId}`,
      detail: { status },
    }));
  },
});
// Meeting list: a multi-track meeting is ended once the host pressed End (any phase after OPEN).
app.locals.meetingEnded = (id) => {
  try {
    const phase = multiTrack.store?.load(id)?.phase;
    return Boolean(phase && phase !== "OPEN");
  } catch {
    return false;
  }
};
app.locals.updateModerator=(id,member,enabled)=>{
  const state=multiTrack.store?.load(id);
  if(state&&!state.deleted){
    const roles=new Set(state.moderators||[]);if(enabled)roles.add(member);else roles.delete(member);
    state.moderators=[...roles];multiTrack.store.save(state);
  }
  for(const socket of io.sockets.sockets.values()){
    if(socket.request.session?.user?.emailId===member && (socket.data.pilotMeeting===id||socket.data.meetingRoom===`meeting:${id}`))socket.disconnect(true);
  }
};
configRoutes(app, { frontendDist });

io.on("connect", (socket) => {
  socket.use(createSessionRefresh(socket));
  // Personal room for notifications and chat messages.
  const sessionEmail = socket.request.session?.user?.emailId;
  if (sessionEmail) socket.join(userRoom(sessionEmail));

  const onLeave = liveAudioRelay.register(socket);
  multiTrack.register(socket);
  registerLiveHandlers(socket, liveAnalyzer, {
    loadMeeting: getStoredMeetId, verifyApplied: verifyLiveApplied, insights: multiTrack.insights,
  });
  registerMeetingHandlers(io, socket, getStoredMeetId, {
    onLeave,
    resolveDirectory: async (emails, meeting) => {
      const projList = meeting?.projectId
        ? (await listAccessibleProjects(emails[0] || "", { projectsCollection: projects, usersCollection: users }))
            .filter((p) => p.id === meeting.projectId)
        : [];
      return buildMemberDirectory(emails, projList, users);
    },
    claimProjectParticipant,
  });
});

const port = Number(process.env.PORT || 8000);
httpServer.listen(port, fixtureModeEnabled() ? "127.0.0.1" : undefined, () => {
  console.log(`Server is listening on port ${port} localhost`);
});
