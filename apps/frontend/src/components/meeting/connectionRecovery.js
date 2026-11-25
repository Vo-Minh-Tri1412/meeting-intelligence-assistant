/** Socket.IO reconnect policy; mediasoup transports are recreated after rejoining. */

/**
 * Decide what to do after the meeting socket disconnects.
 *  - "none": we disconnected on purpose (leaving the meeting).
 *  - "auto": Socket.IO reconnects by itself (transport closed, ping timeout...).
 *  - "reconnect": server-side disconnect; the page must call socket.connect() after delayMs.
 *  - "give-up": too many server disconnects without a successful rejoin.
 */
export function createSocketReconnectPolicy({ maxAttempts = 6, baseDelayMs = 1000, maxDelayMs = 10000 } = {}) {
  let attempts = 0;
  return {
    onDisconnect(reason) {
      if (reason === "io client disconnect") return { action: "none" };
      if (reason !== "io server disconnect") return { action: "auto" };
      if (attempts >= maxAttempts) return { action: "give-up" };
      const delayMs = Math.min(baseDelayMs * 2 ** attempts, maxDelayMs);
      attempts += 1;
      return { action: "reconnect", delayMs };
    },
    /** Call when the room was (re)joined successfully. */
    onJoined() {
      attempts = 0;
    },
    get attempts() {
      return attempts;
    },
  };
}
