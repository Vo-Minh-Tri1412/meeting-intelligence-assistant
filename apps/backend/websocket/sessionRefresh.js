/** True when the store answered but the session no longer exists (logged out / expired). */
export function isMissingSessionError(error) {
  return /failed to load session/i.test(String(error?.message || ""));
}

/**
 * Socket.IO per-packet middleware that refreshes the express session.
 *
 * A session that is really gone ends the socket (the client then reconnects, fails the
 * handshake and is sent to login). A temporary store error (e.g. Redis reconnecting) must NOT
 * disconnect: the packet continues with the session already loaded for this socket.
 * Disconnecting on such errors removed every participant from the call at the same moment.
 */
export function createSessionRefresh(socket, { log = console, logEveryMs = 30000, now = Date.now } = {}) {
  const req = socket.request;
  let lastLog = -Infinity;
  const warn = (message) => {
    const at = now();
    if (at - lastLog < logEveryMs) return;
    lastLog = at;
    log.warn?.(message);
  };

  return (_packet, next) => {
    const session = req.session;
    if (!session || typeof session.reload !== "function") {
      socket.disconnect(true);
      return;
    }
    session.reload((error) => {
      if (!error) {
        req.session.save(() => {});
        next();
        return;
      }
      if (isMissingSessionError(error)) {
        log.warn?.(`[socket] session ended, disconnecting ${socket.id}`);
        socket.disconnect(true);
        return;
      }
      warn(`[socket] session store unavailable, keeping ${socket.id} connected: ${error.message || error}`);
      next();
    });
  };
}
