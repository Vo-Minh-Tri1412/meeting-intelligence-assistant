import { createHash } from "node:crypto";

const ROOM_TTL_SECONDS = 12 * 60 * 60;
const TOKEN_TTL_SECONDS = 5 * 60;
const API = "https://api.daily.co/v1";

export function dailyUserId(meetingId, socketId) {
  return createHash("sha256").update(JSON.stringify([meetingId, socketId])).digest("hex").slice(0, 32);
}

export function createDailyMedia({ apiKey, fetchImpl = fetch, now = Date.now } = {}) {
  const roomRequests = new Map();
  const roomName = (id) => `mia-${id}`;
  const seconds = () => Math.floor(now() / 1000);

  async function call(method, endpoint, body) {
    if (!apiKey) throw new Error("Daily is not configured on this server.");
    const response = await fetchImpl(API + endpoint, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    return response;
  }

  async function ensureRoom(id) {
    if (roomRequests.has(id)) return roomRequests.get(id);
    const name = roomName(id);
    const ready = (async () => {
      let response = await call("POST", "/rooms", {
        name, privacy: "private",
        properties: {
          exp: seconds() + ROOM_TTL_SECONDS,
          eject_at_room_exp: true,
          max_participants: 6,
          sfu_switchover: 0.5,
          enable_mesh_sfu: false,
          enforce_unique_user_ids: true,
          enable_knocking: false,
          enable_screenshare: false,
          start_audio_off: true,
          start_video_off: true,
        },
      });
      if (response.status === 400 || response.status === 409) {
        response = await call("GET", `/rooms/${name}`);
      }
      if (!response.ok) throw new Error("Daily could not open the media room.");
      const room = await response.json();
      const url = new URL(room.url);
      // Daily omits sfu_switchover from returned config for some domains.
      // The SDK checks the actual topology before enabling media.
      if (room.name !== name || room.privacy !== "private"
        || url.protocol !== "https:" || !url.hostname.endsWith(".daily.co") || url.pathname !== `/${name}`) {
        throw new Error("Daily returned an unexpected media room.");
      }
      return room.url;
    })();
    roomRequests.set(id, ready);
    try { return await ready; } finally { roomRequests.delete(id); }
  }

  return {
    async authorize(meetingId, socketId) {
      const url = await ensureRoom(meetingId);
      const response = await call("POST", "/meeting-tokens", {
        properties: {
          room_name: roomName(meetingId),
          user_id: dailyUserId(meetingId, socketId),
          exp: seconds() + TOKEN_TTL_SECONDS,
          is_owner: false,
          start_audio_off: true,
          start_video_off: true,
          permissions: { canSend: ["audio", "video"], canAdmin: false },
        },
      });
      if (!response.ok) throw new Error("Daily could not authorize the media session.");
      const { token } = await response.json();
      if (typeof token !== "string" || !token) throw new Error("Daily could not authorize the media session.");
      return { url, token };
    },
    async close(meetingId) {
      await roomRequests.get(meetingId)?.catch(() => {});
      const response = await call("DELETE", `/rooms/${roomName(meetingId)}`);
      if (!response.ok && response.status !== 404) throw new Error("Daily could not close the media room.");
    },
  };
}
