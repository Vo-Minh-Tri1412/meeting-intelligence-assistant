/**
 * Connection recovery for the meeting room (pure logic, unit-tested in tests/meeting-recovery.test.mjs).
 *
 * Two failure modes used to leave every participant alone in "their own call" while the server
 * still had them all in one room:
 *  1. The server ended the socket ("io server disconnect"). Socket.IO never reconnects that case
 *     by itself, so the page silently stayed offline.
 *  2. A WebRTC peer connection went "failed" and the peer was dropped without any retry.
 */

const defaultSetTimer = (fn, ms) => setTimeout(fn, ms);
const defaultClearTimer = (timer) => clearTimeout(timer);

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

/**
 * Exactly one side of a peer pair sends the ICE-restart offer, so both peers never send
 * competing offers at the same time (offer glare breaks the renegotiation).
 */
export function isIceInitiator(selfSocketId, remoteSocketId) {
  return String(selfSocketId || "") < String(remoteSocketId || "");
}

/**
 * Drives ICE restarts for one RTCPeerConnection from its connectionState changes.
 *  - "disconnected" for longer than disconnectedGraceMs is treated as "failed".
 *  - "failed": the initiator calls restart() (ICE-restart offer); the other side waits for it.
 *    Each attempt has failTimeoutMs to reach "connected"; after maxRestarts attempts, giveUp().
 *  - "connected" resets the attempt counter.
 */
export function createIceRecovery({
  isInitiator,
  restart,
  giveUp,
  maxRestarts = 3,
  failTimeoutMs = 15000,
  disconnectedGraceMs = 5000,
  setTimer = defaultSetTimer,
  clearTimer = defaultClearTimer,
}) {
  let state = "new";
  let attempts = 0;
  let timer = null;
  let done = false;

  const clear = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  const handleFailure = () => {
    if (done || state === "connected") return;
    clear();
    if (attempts >= maxRestarts) {
      done = true;
      giveUp();
      return;
    }
    attempts += 1;
    if (isInitiator) restart(attempts);
    timer = setTimer(() => {
      timer = null;
      if (state !== "connected") handleFailure();
    }, failTimeoutMs);
  };

  return {
    onStateChange(next) {
      if (done) return;
      state = next;
      if (next === "connected") {
        clear();
        attempts = 0;
      } else if (next === "disconnected") {
        if (timer === null) {
          timer = setTimer(() => {
            timer = null;
            if (state === "disconnected" || state === "failed") handleFailure();
          }, disconnectedGraceMs);
        }
      } else if (next === "failed") {
        // An attempt already in flight keeps its own timeout.
        if (attempts === 0 || timer === null) handleFailure();
      } else if (next === "closed") {
        done = true;
        clear();
      }
    },
    dispose() {
      done = true;
      clear();
    },
    get attempts() {
      return attempts;
    },
  };
}
