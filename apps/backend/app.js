import express from "express";
import { createCallEndHandler } from "./websocket/callEndHandler.js";
import { registerMeetingHandlers } from "./websocket/meetingHandlers.js";
import { getStoredMeetId } from "./data/meets.js";
import configRoutes from "./routes/index.js";
import cors from "cors";
import { Server } from "socket.io";
import { createServer } from "http";
import authorizeUser from "./websocket/socketController.js";
import sessionMiddleware from "./middleware/sessionMiddleware.js";
import { corsConfig } from "./config/settings.js";
import { connectDB } from "./config/mongoConnection.js";
import "dotenv/config.js";
import { getRedisClient } from "./config/redisConnect.js";
import { MediaJobs } from "./media/jobs.js";
import { mediaRouter } from "./media/routes.js";
import { media } from "./config/mongoCollections.js";
import { fileURLToPath } from "node:url";

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

let httpServer = createServer(app);
let io = new Server(httpServer, { cors: corsConfig });

app.use(cors(corsConfig));

app.use(sessionMiddleware);

io.engine.use(sessionMiddleware);
io.use(authorizeUser);

app.use((req, res, next) => {
  req.io = io;
  return next();
});

const mediaJobs = new MediaJobs({ root: fileURLToPath(new URL("../../", import.meta.url)) });
app.use("/media", mediaRouter({ jobs: mediaJobs, collection: media,
  maxBytes: Number(process.env.MEETING_AUDIO_MAX_UPLOAD_BYTES) || 2 * 1024 ** 3 }));
configRoutes(app);

//*********** call based CODE *************************

let client = await getRedisClient();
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
  const user = socket.request.session.user; //join room with your email;
  const emailId = user.emailId;
  socket.join(emailId);

  socket.on("call-initiated-join-room", async () => {
    if (!client) return;
    const meetId = await client.get(user.emailId);
    if (meetId) {
      socket.join(meetId);
      console.log(socket.id, meetId, user.emailId);
    }
  });

  socket.on("offer", async ({ data }) => {
    if (!client) return;
    //from user@test.com
    const { offer } = data;
    const meetId = await client.get(user.emailId);
    if (meetId) {
      console.log("--------------------------------------------");
      console.log(meetId, "offer", user.emailId);
      console.log(offer);
      console.log("--------------------------------------------");
      socket.join(meetId);
      socket.to(meetId).emit("offer:receive", { msg: offer });
    }
  });

  socket.on("answer", async (data) => {
    if (!client) return;
    //from user@ex.com
    // console.log(data);
    const meetId = await client.get(user.emailId);
    if (meetId) {
      console.log("--------------------------------------------");
      console.log(meetId, "answer", user.emailId);
      console.log(data.answer);
      console.log("--------------------------------------------");

      socket.join(meetId);
      socket.to(meetId).emit("answer:received", { msg: data.answer });
    }
  });

  socket.on("icecandidate", async (data) => {
    if (!client) return;
    const meetId = await client.get(user.emailId);
    if (meetId) {
      console.log("--------------------------------------------");
      console.log(meetId, "icecndiate", user.emailId);
      console.log("--------------------------------------------");

      socket.join(meetId);
      const { candiates } = data;
      socket.to(meetId).emit("icecandidate:receive", { msg: candiates });
    }
  });

  socket.on("callEnd", createCallEndHandler(client, user, socket));

  socket.on("disconnect", async () => {
    // const meetId = await client.get(user.emailId);
    // if (meetId) {
    //   socket.leave(meetId);
    // }
  });

  socket.on("reconnect", async () => {
    if (!client) return;
    const meetId = await client.get(user.emailId);
    if (meetId) {
      socket.join(meetId);
    }
  });

  registerMeetingHandlers(io, socket, getStoredMeetId);
});
httpServer.listen(Number(process.env.PORT || 8000), () => {
  console.log(`Server is listening on port ${process.env.PORT || 8000} localhost`);
});

// ************** For MongoDB atlas **********
// let client

// const start = async () => {
//     try {
//       await connectDB(process.env.MONGO_URI);

//       httpServer.listen(8000, ()=>{
//         console.log("Server is listening on port 8000 localhost");
//     });
//     } catch (error) {
//       console.log(error);
//     }
//   };

// start();
