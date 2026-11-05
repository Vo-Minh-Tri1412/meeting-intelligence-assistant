export function createCallEndHandler(client, user, socket) {
  return async () => {
    if (!client) return;
    try {
      const meetingId = await client.get(user.emailId);
      if (meetingId) socket.to(meetingId).emit("callEnd:receive", { msg: "call end" });
    } catch {
      socket.emit("call:error", { message: "Call signaling is temporarily unavailable." });
    }
  };
}
