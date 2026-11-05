/** Register signaling only after server-side membership and room-capacity checks. */
export function registerMeetingHandlers(io, socket, getMeeting) {
  const currentRoom = () => socket.data.meetingRoom && socket.rooms.has(socket.data.meetingRoom)
    ? socket.data.meetingRoom : null;
  const leave = () => {
    const room = socket.data.meetingRoom;
    if (!room) return;
    socket.data.meetingRoom = undefined;
    socket.leave(room);
    socket.to(room).emit("meeting:peer-left", { name: socket.data.meetingName });
  };
  socket.on("meeting:join", async (meetingId) => {
    try {
      if (typeof meetingId !== "string" || !meetingId) return;
      const email = socket.request.session?.user?.emailId;
      const meeting = await getMeeting(meetingId);
      if (!email || ![meeting.owner?.emailId, meeting.user?.emailId].includes(email)) {
        socket.emit("meeting:error", { message: "You are not authorized to join this meeting." });
        return;
      }
      if (!socket.connected) return;
      const room = `meeting:${meetingId}`;
      const members = [...(io.sockets.adapter.rooms.get(room) || [])].filter((id) => id !== socket.id);
      if (members.length >= 2) {
        socket.emit("meeting:error", { message: "This meeting supports two connected participants." });
        return;
      }
      const participants = members.map((id) => io.sockets.sockets.get(id)?.data.meetingName).filter(Boolean);
      if (currentRoom() === room) {
        socket.emit("meeting:joined", { participants });
        return;
      }
      leave();
      socket.data.meetingRoom = room;
      socket.data.meetingName = email;
      await socket.join(room);
      socket.emit("meeting:joined", { participants });
      socket.to(room).emit("meeting:peer-joined", { name: email });
    } catch {
      socket.emit("meeting:error", { message: "Unable to join this meeting. Check access and try again." });
    }
  });
  for (const event of ["meeting:offer", "meeting:answer", "meeting:ice"]) {
    socket.on(event, (payload) => {
      const room = currentRoom();
      if (room) socket.to(room).emit(event, payload);
    });
  }
  socket.on("meeting:chat", (text) => {
    const room = currentRoom();
    if (!room || typeof text !== "string" || !text.trim()) return;
    io.to(room).emit("meeting:chat", { id: socket.id, name: socket.data.meetingName,
      text: text.trim().slice(0, 1000), timestamp: new Date().toISOString() });
  });
  socket.on("meeting:leave", (meetingId) => {
    if (socket.data.meetingRoom === `meeting:${meetingId}`) leave();
  });
  socket.on("disconnect", leave);
}
