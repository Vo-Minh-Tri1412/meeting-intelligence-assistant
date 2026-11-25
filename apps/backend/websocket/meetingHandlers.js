import {
  getMeetingParticipants,
  MAX_MEETING_PARTICIPANTS,
  normalizeMeetingEmail,
} from "../data/meets.js";

function cleanName(value) {
  if (!value || typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, 80);
}

/** How long a host may be disconnected (network blip, tunnel reconnect) before the meeting ends. */
export const HOST_RECONNECT_GRACE_MS = 45000;

// Pending "host vanished" timers per io server: Map<room, timer>.
const hostGraceTimers = new WeakMap();
function graceTimersFor(io) {
  let timers = hostGraceTimers.get(io);
  if (!timers) {
    timers = new Map();
    hostGraceTimers.set(io, timers);
  }
  return timers;
}

// Shared room recording start time per io server: Map<room, epochMs>.
const roomStartTimes = new WeakMap();
function startTimesFor(io) {
  let starts = roomStartTimes.get(io);
  if (!starts) {
    starts = new Map();
    roomStartTimes.set(io, starts);
  }
  return starts;
}

function roomHasHost(io, room) {
  for (const id of io.sockets.adapter.rooms.get(room) || []) {
    if (io.sockets.sockets.get(id)?.data?.isMeetingHost) return true;
  }
  return false;
}

function roomHasOtherHost(io, room, currentSocketId) {
  for (const id of io.sockets.adapter.rooms.get(room) || []) {
    if (id !== currentSocketId && io.sockets.sockets.get(id)?.data?.isMeetingHost) return true;
  }
  return false;
}

/** Register signaling only after server-side membership and room-capacity checks (up to 6 participants). */
export function registerMeetingHandlers(
  io,
  socket,
  getMeeting,
  {
    maxParticipants = MAX_MEETING_PARTICIPANTS,
    onLeave = () => {},
    resolveDirectory = null,
    claimProjectParticipant = null,
    hostGraceMs = HOST_RECONNECT_GRACE_MS,
    setTimer = (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref?.();
      return timer;
    },
    clearTimer = (timer) => clearTimeout(timer),
    log = console,
  } = {},
) {
  const graceTimers = graceTimersFor(io);
  const startTimes = startTimesFor(io);
  const cancelHostGrace = (room) => {
    const timer = graceTimers.get(room);
    if (timer === undefined) return;
    clearTimer(timer);
    graceTimers.delete(room);
  };
  const endedByHostPayload = (room, hostEmail) => ({
    meetingId: room.startsWith("meeting:") ? room.slice("meeting:".length) : null,
    mediaId: null,
    hostEmail,
  });

  const currentRoom = () =>
    socket.data.meetingRoom && socket.rooms.has(socket.data.meetingRoom)
      ? socket.data.meetingRoom
      : null;

  /**
   * explicit=true: the host chose to leave/end -> end the meeting for everyone now.
   * explicit=false: the host's connection dropped -> wait hostGraceMs for the host to rejoin
   * before ending, so a short network/tunnel hiccup does not kick everyone out.
   */
  const leave = ({ explicit = true, allowHostGrace = true } = {}) => {
    const room = socket.data.meetingRoom;
    if (!room) return;
    if (socket.data.isMeetingHost) {
      const hostEmail = socket.data.meetingName;
      if (explicit) {
        if (!roomHasOtherHost(io, room, socket.id)) {
          cancelHostGrace(room);
          socket.to(room).emit("meeting:ended-by-host", endedByHostPayload(room, hostEmail));
        }
      } else if (!allowHostGrace) {
        cancelHostGrace(room);
      } else if (!roomHasOtherHost(io, room, socket.id) && !graceTimers.has(room)) {
        graceTimers.set(room, setTimer(() => {
          graceTimers.delete(room);
          if (roomHasHost(io, room)) return;
          log.warn?.(`[meeting] host did not reconnect to ${room} within ${hostGraceMs}ms, ending meeting`);
          io.to(room).emit("meeting:ended-by-host", endedByHostPayload(room, hostEmail));
        }, hostGraceMs));
      }
    }
    onLeave();
    socket.data.meetingRoom = undefined;
    socket.data.isMeetingHost = false;
    socket.leave(room);
    socket.leave(`protected:${room}`);
    if (!(io.sockets.adapter.rooms.get(room)?.size > 0)) {
      startTimes.delete(room);
    }
    socket.to(room).emit("meeting:peer-left", {
      socketId: socket.id,
      name: socket.data.meetingName,
      displayName: socket.data.displayName || "",
    });
  };

  socket.on("meeting:join", async (rawPayload) => {
    try {
      const meetingId =
        typeof rawPayload === "string"
          ? rawPayload
          : (rawPayload && typeof rawPayload.meetingId === "string" ? rawPayload.meetingId : "");
      const requestedDisplayName =
        rawPayload && typeof rawPayload === "object" ? cleanName(rawPayload.displayName) : "";
      if (!meetingId) return;
      const email = socket.request.session?.user?.emailId;
      const sessionDisplayName = cleanName(socket.request.session?.user?.displayName);
      const meeting = await getMeeting(meetingId);
      if (meeting.captureMode === "MULTITRACK") throw Error("Use the multi-track session");
      let roster = getMeetingParticipants(meeting);
      const normalizedEmail = normalizeMeetingEmail(email);
      if (!email) {
        socket.emit("meeting:error", { message: "You are not authorized to join this meeting." });
        return;
      }
      if (!roster.includes(normalizedEmail) && meeting.projectId && claimProjectParticipant) {
        if (meeting.captureMode !== 'MULTITRACK' && roster.length >= maxParticipants) {
          socket.emit("meeting:error", { message: `This meeting supports up to ${maxParticipants} participants.` });
          return;
        }
        const claimed = await claimProjectParticipant(meeting, email).catch(() => false);
        if (claimed) {
          roster = Array.from(new Set([...roster, normalizedEmail]));
        }
      }
      if (!roster.includes(normalizedEmail)) {
        socket.emit("meeting:error", { message: "You are not authorized to join this meeting." });
        return;
      }
      if (!socket.connected) return;
      const room = `meeting:${meetingId}`;
      const members = [...(io.sockets.adapter.rooms.get(room) || [])].filter((id) => id !== socket.id);
      if (members.length >= maxParticipants) {
        socket.emit("meeting:error", {
          message: `This meeting supports up to ${maxParticipants} connected participants.`,
        });
        return;
      }
      const duplicateSession = members.find((id) => {
        const memberSocket = io.sockets.sockets.get(id);
        return normalizeMeetingEmail(memberSocket?.data?.meetingName) === normalizedEmail;
      });
      if (duplicateSession) {
        socket.emit("meeting:error", {
          message: "This account is already connected to this meeting in another tab.",
        });
        return;
      }

      const directory = resolveDirectory
        ? await resolveDirectory(Array.from(new Set([email, ...roster])), meeting).catch(() => ({}))
        : {};
      const resolvedSelfName =
        requestedDisplayName ||
        directory[email.toLowerCase()]?.name ||
        sessionDisplayName ||
        "";

      const peers = members
        .map((id) => {
          const peerSocket = io.sockets.sockets.get(id);
          if (!peerSocket?.data.meetingName) return null;
          const peerEmail = peerSocket.data.meetingName;
          const peerDisplay =
            peerSocket.data.displayName ||
            directory[peerEmail.toLowerCase()]?.name ||
            "";
          return {
            socketId: id,
            name: peerEmail,
            displayName: peerDisplay,
          };
        })
        .filter(Boolean);
      const participants = peers.map((peer) => peer.name);
      const hostEmail = meeting.owner?.emailId || "";
      const normalizedHostEmail = normalizeMeetingEmail(hostEmail);
      const serverNowMs = Date.now();
      if (!startTimes.has(room)) startTimes.set(room, serverNowMs);
      const joinedPayload = {
        meetingId,
        participants,
        peers,
        selfSocketId: socket.id,
        selfEmail: email,
        selfDisplayName: resolvedSelfName,
        isHost: Boolean(normalizedHostEmail && normalizedHostEmail === normalizedEmail),
        hostEmail,
        meetingTitle: meeting.name || "",
        projectId: meeting.projectId || null,
        roster,
        directory,
        recordingStartedAt: startTimes.get(room),
        serverNowMs,
      };
      if (currentRoom() === room) {
        socket.data.displayName = resolvedSelfName;
        socket.emit("meeting:joined", joinedPayload);
        return;
      }
      leave({ explicit: false, allowHostGrace: false });
      if (joinedPayload.isHost) cancelHostGrace(room);
      socket.data.meetingRoom = room;
      socket.data.meetingName = email;
      socket.data.displayName = resolvedSelfName;
      socket.data.isMeetingHost = joinedPayload.isHost;
      await socket.join(room);
      if(email===hostEmail || meeting.moderators?.includes(email)) await socket.join(`protected:${room}`);
      socket.emit("meeting:joined", joinedPayload);
      socket.to(room).emit("meeting:peer-joined", {
        socketId: socket.id,
        name: email,
        displayName: resolvedSelfName,
      });
    } catch (err) {
      const message = err?.message === "Use the multi-track session"
        ? "This meeting requires multi-track mode. Please refresh or join via the multi-track room."
        : (err?.message || "Unable to join this meeting. Check access and try again.");
      socket.emit("meeting:error", { message });
    }
  });

  for (const event of ["meeting:offer", "meeting:answer", "meeting:ice"]) {
    socket.on(event, (payload) => {
      const room = currentRoom();
      if (!room) return;
      if (payload && typeof payload === "object" && typeof payload.to === "string") {
        const roomMembers = io.sockets.adapter.rooms.get(room);
        if (!roomMembers || !roomMembers.has(payload.to) || payload.to === socket.id) return;
        const targetSocket = io.sockets.sockets.get(payload.to);
        if (targetSocket) {
          targetSocket.emit(event, {
            ...payload,
            from: socket.id,
            name: socket.data.meetingName,
            displayName: socket.data.displayName || "",
          });
        }
        return;
      }
      socket.to(room).emit(event, payload);
    });
  }

  socket.on("meeting:chat", (text) => {
    const room = currentRoom();
    if (!room || typeof text !== "string" || !text.trim()) return;
    io.to(room).emit("meeting:chat", {
      id: socket.id,
      name: socket.data.meetingName,
      displayName: socket.data.displayName || "",
      text: text.trim().slice(0, 1000),
      timestamp: new Date().toISOString(),
    });
  });

  socket.on("meeting:ended-by-host", async (payload) => {
    const meetingId = payload?.meetingId;
    const mediaId = payload?.mediaId;
    const room = currentRoom();
    if (!room || typeof meetingId !== "string" || room !== `meeting:${meetingId}`) return;
    try {
      const meeting = await getMeeting(meetingId);
      const hostEmail = meeting?.owner?.emailId || "";
      const normalizedHostEmail = normalizeMeetingEmail(hostEmail);
      const normalizedSenderEmail = normalizeMeetingEmail(socket.data.meetingName);
      if (normalizedHostEmail && normalizedHostEmail !== normalizedSenderEmail) return;
      socket.to(room).emit("meeting:ended-by-host", {
        meetingId,
        mediaId: typeof mediaId === "string" ? mediaId : null,
        hostEmail: socket.data.meetingName,
      });
    } catch {
      /* Ignore lookup error on room teardown */
    }
  });

  socket.on("meeting:leave", (meetingId) => {
    if (socket.data.meetingRoom === `meeting:${meetingId}`) leave({ explicit: true });
  });
  socket.on("disconnect", (reason) => {
    const room = socket.data.meetingRoom;
    if (room) {
      // Diagnostic: why a participant dropped out of a live call.
      log.warn?.(
        `[meeting] ${socket.data.meetingName || "?"} (${socket.id}) disconnected from ${room}: ${reason || "unknown"}`,
      );
    }
    leave({ explicit: false });
  });
}
