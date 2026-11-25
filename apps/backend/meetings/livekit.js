import { AccessToken } from "livekit-server-sdk";

export async function createLiveKitMediaToken(
  { meetingId, identity, displayName },
  env = process.env,
) {
  const serverUrl = env.LIVEKIT_URL?.trim();
  const apiKey = env.LIVEKIT_API_KEY?.trim();
  const apiSecret = env.LIVEKIT_API_SECRET?.trim();
  if (!serverUrl || !apiKey || !apiSecret) {
    throw Error("Server-side meeting media is not configured. Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET.");
  }

  let url;
  try {
    url = new URL(serverUrl);
  } catch {
    throw Error("LIVEKIT_URL must be a valid ws:// or wss:// URL.");
  }
  if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw Error("LIVEKIT_URL must be a valid ws:// or wss:// URL.");
  }
  if (!meetingId || !identity) throw Error("Meeting media requires an authorized identity and meeting.");

  const room = `meeting:${meetingId}`;
  const token = new AccessToken(apiKey, apiSecret, {
    identity,
    name: displayName || identity,
    ttl: "4h",
  });
  token.addGrant({
    roomJoin: true,
    room,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });

  return { serverUrl, token: await token.toJwt() };
}
