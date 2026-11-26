// Pure helpers for the multi-track call screen (tested in tests/multitrack-call.test.mjs).

/**
 * What the user sees on the mic button.
 *   off      – mic off
 *   waiting  – mic on, but every microphone slot is taken (granted automatically when one frees up)
 *   starting – waiting for microphone access or a server reply
 *   live     – approved to speak, independent of recording
 *   stopping – saving the last audio after turning the mic off
 */
export function micPhase({ wanted, turn, capture }) {
  if (capture === "FLUSHING") return "stopping";
  if (!wanted) return "off";
  if (turn?.approvedAt) return "live";
  return turn ? "waiting" : "starting";
}

/** My open (not ended) turn in the status the server pushed. */
export const myTurn = (status) => (status?.turns || []).find((t) => t.mine && !t.endedAt) || null;

/** Shared recording elapsed seconds derived from server timestamps so all participants see the same clock. */
export function sharedElapsedSec(status, nowMs = Date.now(), clockOffsetMs = 0) {
  const anchorIso = status?.recording_started_at || status?.created_at;
  if (!anchorIso) return 0;
  const startedMs = Date.parse(anchorIso);
  if (!Number.isFinite(startedMs)) return 0;
  return Math.max(0, Math.floor((nowMs + clockOffsetMs - startedMs) / 1000));
}

/** Format a concise list of who is currently talking. */
export function activeSpeakersSummary(names = [], maxNames = 2) {
  const clean = [...new Set(names.map((n) => String(n || "").trim()).filter(Boolean))];
  if (!clean.length) return "";
  if (clean.length <= maxNames) return clean.join(", ");
  return `${clean.slice(0, maxNames).join(", ")} +${clean.length - maxNames}`;
}

/** Display name for an email from the workspace member directory. */
export function nameFor(email, directory = {}) {
  const key = String(email || "").toLowerCase();
  return directory[key]?.name || key.split("@")[0] || "Participant";
}

/**
 * Everyone on the roster plus anyone connected, with their call state.
 * peers: [{ id, name: email }] connected over WebRTC.
 */
export function participantsView(status, peers = [], me = "", directory = {}, host = "") {
  const lower = (v) => String(v || "").toLowerCase();
  const connected = new Set([lower(me), ...peers.map((p) => lower(p.name))]);
  const emails = [...new Set([...(status?.roster || []), ...connected].map(lower).filter(Boolean))];
  const micOn = new Set((status?.mic_on || []).map(lower));
  const waiting = new Set((status?.waiting || []).map(lower));
  const moderators = new Set((status?.moderators || []).map(lower));
  return emails
    .map((email) => ({
      email,
      name: nameFor(email, directory),
      avatarVersion: directory[email]?.avatarVersion || null,
      profileColor: directory[email]?.profileColor || null,
      isMe: email === lower(me),
      isHost: email === lower(host),
      isModerator: moderators.has(email),
      connected: connected.has(email),
      micOn: micOn.has(email),
      waiting: waiting.has(email),
      turnId: (status?.turns || []).find((t) => lower(t.participant_id) === email && !t.endedAt)?.turn_id || null,
    }))
    .sort((a, b) => Number(b.isMe) - Number(a.isMe) || Number(b.connected) - Number(a.connected)
      || Number(b.isHost) - Number(a.isHost) || a.name.localeCompare(b.name));
}

/** Live transcription is blocked on the server (e.g. ASR runtime/model missing): the reason, else "". */
/**
 * Why the camera / microphone could not start, as a hint the user can act on (English key for t()).
 * `kind` is "camera" or "microphone".
 */
export function mediaErrorKey(error, kind = "camera", env = globalThis) {
  const name = error?.name || "";
  const message = String(error?.message || "");
  const cam = kind === "camera";
  if (env?.isSecureContext === false || (!env?.navigator?.mediaDevices && name !== "NotAllowedError")) {
    return "The camera and microphone need HTTPS. Open the https:// link (or localhost).";
  }
  if (name === "NotAllowedError" || name === "SecurityError") {
    if (/system/i.test(message)) {
      return cam
        ? "Windows is blocking the camera: Settings → Privacy & security → Camera → allow apps (and the browser)."
        : "Windows is blocking the microphone: Settings → Privacy & security → Microphone → allow apps (and the browser).";
    }
    return cam
      ? "The browser blocked the camera for this site: click the icon left of the address bar → allow Camera, then reload."
      : "The browser blocked the microphone for this site: click the icon left of the address bar → allow Microphone, then reload.";
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return cam
      ? "The camera is being used by another app or tab (Zoom, Teams, another meeting). Close it and try again."
      : "The microphone is being used by another app. Close it and try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return cam ? "No camera was found on this device." : "No microphone was found on this device.";
  }
  return "";
}
