// Everyone in the meeting can read live proposals;
// only the meeting host can change settings, trigger runs or decide proposals.
//   client → server: live:sync, live:settings, live:analyze-now, live:dismiss, live:restore, live:applied
//   server → room:   live:status, live:proposals, live:run, live:proposal-status

export function isMeetingHost(meeting, email) {
  const hostEmail = typeof meeting?.owner?.emailId === "string"
    ? meeting.owner.emailId.trim().toLowerCase()
    : "";
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  return Boolean(normalizedEmail) && hostEmail === normalizedEmail;
}

export function registerLiveHandlers(socket, analyzer, { loadMeeting, verifyApplied, insights }) {
  const inRoom = (meetingId) => typeof meetingId === "string"
    && (
      (socket.data?.meetingRoom === `meeting:${meetingId}` && socket.rooms?.has(`meeting:${meetingId}`))
      || socket.rooms?.has(`pilot:${meetingId}`)
    );

  const access = async (request, { hostOnly = false } = {}) => {
    const meetingId = request?.meetingId;
    if (!inRoom(meetingId)) throw new Error("You are not in this meeting.");
    const email = socket.data?.meetingName || socket.request?.session?.user?.emailId;
    const meeting = await loadMeeting(meetingId);
    const isHost = isMeetingHost(meeting, email);
    // Everyone in the meeting may view proposals; only the host changes settings or decides.
    const isParticipant = isHost || meeting?.moderators?.includes(email)
      || (Array.isArray(meeting?.participants) && meeting.participants.includes(email));
    if (!isParticipant) throw Error('Transcript access denied');
    if (hostOnly && !isHost) throw new Error("Only the host can do this.");
    return { meetingId, email, isHost, meeting };
  };

  const on = (event, options, handler) => {
    socket.on(event, async (request, reply) => {
      const respond = typeof reply === "function" ? reply : () => {};
      try {
        const ctx = await access(request, options);
        respond(await handler(request, ctx));
      } catch (error) {
        respond({ ok: false, message: error?.message || "Unknown error." });
      }
    });
  };

  on("live:sync", {}, async (_, { meetingId, isHost }) => ({
    ok: true, isHost, ...(await analyzer.snapshot(meetingId)),
  }));

  on("live:insights:sync", {}, async (_, { meetingId, email, meeting }) => {
    if (!insights || meeting?.captureMode !== "MULTITRACK") return { ok: true, enabled: false };
    if (socket.data?.pilotMeeting !== meetingId || !socket.rooms?.has(`pilot:${meetingId}`)
      || !meeting.participants?.includes(email)) throw Error("Transcript access denied");
    const snapshot = await insights.snapshot(meetingId, email);
    if (socket.data?.pilotMeeting !== meetingId || !socket.rooms?.has(`pilot:${meetingId}`)) {
      throw Error("You are not in this meeting.");
    }
    return { ok: true, ...snapshot };
  });

  on("live:settings", { hostOnly: true }, (req, { meetingId }) => analyzer.updateSettings(meetingId, {
    auto: typeof req.auto === "boolean" ? req.auto : undefined,
    intervalMs: req.intervalMs === undefined ? undefined : Number(req.intervalMs),
  }));

  on("live:analyze-now", { hostOnly: true }, (_, { meetingId, email }) => analyzer.analyzeNow(meetingId, email));

  on("live:dismiss", { hostOnly: true }, (req, { meetingId, email }) =>
    analyzer.decide(meetingId, String(req.id || ""), "dismissed", email));

  on("live:restore", { hostOnly: true }, (req, { meetingId, email }) =>
    analyzer.decide(meetingId, String(req.id || ""), "pending", email));

  // Sent after POST /actions/proposals/apply succeeds with proposalId = card id.
  // The server confirms the task/event really exists before marking the card.
  on("live:applied", { hostOnly: true }, async (req, { meetingId, email }) => {
    const id = String(req.id || "");
    const applied = await verifyApplied(id);
    if (!applied) return { ok: false, message: "No task or event has been created from this proposal yet." };
    return analyzer.decide(meetingId, id, "applied", email, {
      appliedKind: applied.kind, appliedItemId: applied.id, ...(applied.start && { appliedStart: applied.start }),
    });
  });
}
