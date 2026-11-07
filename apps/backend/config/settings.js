import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import dns from "node:dns";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const dnsServers = process.env.MONGODB_DNS_SERVERS
  ?.split(",")
  .map((server) => server.trim())
  .filter(Boolean);

if (dnsServers?.length) {
  dns.setServers(dnsServers);
}

export const mongoConfig = {
  serverUrl: process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/",
  database: process.env.MONGODB_DATABASE || "Server_Database",
};

const explicitOrigins = new Set([
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:8000",
  "http://127.0.0.1:8000",
  ...(process.env.FRONTEND_ORIGIN
    ? process.env.FRONTEND_ORIGIN.split(",").map((origin) => origin.trim()).filter(Boolean)
    : []),
]);

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (explicitOrigins.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (
      parsed.protocol === "https:" &&
      (parsed.hostname.endsWith(".trycloudflare.com") ||
        parsed.hostname.endsWith(".ts.net") ||
        parsed.hostname.endsWith(".sslip.io"))
    ) {
      return true;
    }
    if (
      parsed.protocol === "http:" &&
      /^192\.168\.\d+\.\d+$|^10\.\d+\.\d+\.\d+$|^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(parsed.hostname)
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export const corsConfig = {
  origin(origin, callback) {
    if (isAllowedOrigin(origin)) {
      callback(null, true);
    } else {
      callback(new Error("Origin not allowed by CORS"));
    }
  },
  credentials: true,
};

export const liveAudioConfig = {
  enabled: process.env.LIVE_AUDIO_ENABLED === "true",
  url: process.env.LIVE_AUDIO_URL || "ws://127.0.0.1:8001/api/internal/live-audio",
  secret: process.env.LIVE_AUDIO_SECRET || "",
  timeoutMs: Number(process.env.LIVE_AUDIO_TIMEOUT_S || 10) * 1000,
};
