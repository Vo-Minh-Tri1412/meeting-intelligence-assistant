import express from "express";
import { registerMeetingHandlers } from "./websocket/meetingHandlers.js";
import { getStoredMeetId, updateStoredMeetInfo } from "./data/meets.js";
import configRoutes from "./routes/index.js";
import cors from "cors";
import { Server } from "socket.io";
import { createServer } from "http";
import authorizeUser from "./websocket/socketController.js";
import sessionMiddleware from "./middleware/sessionMiddleware.js";
import { corsConfig, liveAudioConfig } from "./config/settings.js";
import { createAudioRelay } from "./websocket/audioHandlers.js";
import "dotenv/config.js";
import { MediaJobs } from "./media/jobs.js";
import { mediaRouter } from "./media/routes.js";
import { actionsRouter, buildWorkspaceContext } from "./actions/routes.js";
import { projectsRouter } from "./projects/routes.js";
import { buildMemberDirectory, canAccessProject, listAccessibleProjects } from "./data/projects.js";
import { users, meets, media, tasks, events, transcriptRuns, projects } from "./config/mongoCollections.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
app.set("trust proxy", 1);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

let httpServer = createServer(app);
let io = new Server(httpServer, { cors: corsConfig });
const liveAudioRelay = createAudioRelay(io, liveAudioConfig);

app.use(cors(corsConfig));

app.use(sessionMiddleware);

io.engine.use(sessionMiddleware);
io.use(authorizeUser);

app.use((req, res, next) => {
  req.io = io;
  return next();
});

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const frontendDist = path.join(projectRoot, "apps", "frontend", "dist");
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist, { index: false }));
}

// Serve SPA index.html when browser navigates directly to /media/:mediaId or /projects HTML route
app.get(["/media/:id", "/projects"], (req, res, next) => {
  const indexHtml = path.join(frontendDist, "index.html");
  if ((req.headers.accept || "").includes("text/html") && fs.existsSync(indexHtml)) {
    return res.sendFile(indexHtml);
  }
  return next();
});

const mediaJobs = new MediaJobs({ root: projectRoot });
app.use("/projects", projectsRouter({
  projectsCollection: projects,
  usersCollection: users,
}));
app.use("/media", mediaRouter({
  jobs: mediaJobs,
  collection: media,
  projectsCollection: projects,
  usersCollection: users,
  meetsCollection: meets,
  maxBytes: Number(process.env.MEETING_AUDIO_MAX_UPLOAD_BYTES) || 2 * 1024 ** 3,
  loadWorkspaceContext: (ownerEmail, extra = {}) =>
    buildWorkspaceContext(ownerEmail, tasks, events, {
      ...extra,
      projectsCollection: projects,
      usersCollection: users,
      mediaCollection: media,
      mediaJobs,
    }),
}));
app.use("/actions", actionsRouter({
  tasksCollection: tasks,
  eventsCollection: events,
  runsCollection: transcriptRuns,
  projectsCollection: projects,
  usersCollection: users,
  mediaCollection: media,
  mediaJobs,
  projectRoot,
}));
configRoutes(app, { frontendDist });

io.on("connect", (socket) => {
  const req = socket.request;
  socket.use((__, next) => {
    req.session.reload((err) => {
      if (err) {
        socket.disconnect();
      } else {
        next();
      }
    });
    req.session.save();
  });

  const onLeave = liveAudioRelay.register(socket);
  registerMeetingHandlers(io, socket, getStoredMeetId, {
    onLeave,
    resolveDirectory: async (emails, meeting) => {
      const projList = meeting?.projectId
        ? (await listAccessibleProjects(emails[0] || "", { projectsCollection: projects, usersCollection: users }))
            .filter((p) => p.id === meeting.projectId)
        : [];
      return buildMemberDirectory(emails, projList, users);
    },
    claimProjectParticipant: async (meeting, email) => {
      if (!meeting?.projectId) return false;
      const col = await projects();
      const proj = await col.findOne({ id: meeting.projectId });
      if (!proj || !canAccessProject(proj, email)) return false;
      await updateStoredMeetInfo(meeting.meetId, email);
      return true;
    },
  });
});

const port = Number(process.env.PORT || 8000);
httpServer.listen(port, () => {
  console.log(`Server is listening on port ${port} localhost`);
});
