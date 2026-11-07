import { getMeetingParticipants, MAX_MEETING_PARTICIPANTS } from "../data/meets.js";

/** Register signaling only after server-side membership and room-capacity checks (up to 6 participants). */
export function registerMeetingHandlers(io, socket, getMeeting, { maxParticipants = MAX_MEETING_PARTICIPANTS, onLeave = () => {} } = {}) {
  const currentRoom = () =>
    socket.data.meetingRoom && socket.rooms.has(socket.data.meetingRoom)
      ? socket.data.meetingRoom
      : null;

  const leave = () => {
    const room = socket.data.meetingRoom;
    if (!room) return;
    onLeave();
    socket.data.meetingRoom = undefined;
    socket.leave(room);
    socket.to(room).emit("meeting:peer-left", {
      socketId: socket.id,
      name: socket.data.meetingName,
    });
  };

  socket.on("meeting:join", async (meetingId) => {
    try {
      if (typeof meetingId !== "string" || !meetingId) return;
      const email = socket.request.session?.user?.emailId;
      const meeting = await getMeeting(meetingId);
      const roster = getMeetingParticipants(meeting);
      if (!email || !roster.includes(email)) {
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
      const peers = members
        .map((id) => {
          const peerSocket = io.sockets.sockets.get(id);
          return peerSocket?.data.meetingName
            ? { socketId: id, name: peerSocket.data.meetingName }
            : null;
        })
        .filter(Boolean);
      const participants = peers.map((peer) => peer.name);
      const joinedPayload = {
        participants,
        peers,
        selfSocketId: socket.id,
        selfEmail: email,
        isHost: !meeting.owner?.emailId || meeting.owner.emailId === email,
        meetingTitle: meeting.name || "",
        roster,
      };
      if (currentRoom() === room) {
        socket.emit("meeting:joined", joinedPayload);
        return;
      }
      leave();
      socket.data.meetingRoom = room;
      socket.data.meetingName = email;
      await socket.join(room);
      socket.emit("meeting:joined", joinedPayload);
      socket.to(room).emit("meeting:peer-joined", { socketId: socket.id, name: email });
    } catch {
      socket.emit("meeting:error", { message: "Unable to join this meeting. Check access and try again." });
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
      text: text.trim().slice(0, 1000),
      timestamp: new Date().toISOString(),
    });
  });

  socket.on("meeting:leave", (meetingId) => {
    if (socket.data.meetingRoom === `meeting:${meetingId}`) leave();
  });
  socket.on("disconnect", leave);
}
