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

export function httpCorsConfig(req, callback) {
  // Production serves the SPA and API together, including on custom ports.
  const origin = req.headers.origin;
  const protocol = req.protocol || (req.socket?.encrypted ? "https" : "http");
  const self = `${protocol}://${req.headers.host}`;
  callback(null, origin === self ? { credentials: true, origin: true } : corsConfig);
}

const routerBundle = process.env.LIVE_ROUTER_BUNDLE || "";
const routerMode = process.env.LIVE_ROUTER_MODE;

export const liveAnalysisConfig = {
  autoByDefault: process.env.LIVE_ANALYSIS_AUTO !== "false",
  intervalMs: [30, 60, 120].includes(Number(process.env.LIVE_ANALYSIS_INTERVAL_S))
    ? Number(process.env.LIVE_ANALYSIS_INTERVAL_S) * 1000
    : 60000,
  profile: process.env.LIVE_ANALYSIS_PROFILE === "deep" ? "deep" : "fast",
  pendingContextEnabled: process.env.LIVE_PENDING_CONTEXT_ENABLED === "true",
  routerMode: ["off", "observe", "active"].includes(routerMode)
    ? routerMode : routerBundle ? "observe" : "off",
  routerBundle,
  routerExecutable: process.env.LIVE_ROUTER_PYTHON_EXECUTABLE,
};

export const liveAudioConfig = {
  enabled: process.env.LIVE_AUDIO_ENABLED === "true",
  url: process.env.LIVE_AUDIO_URL || "ws://127.0.0.1:8001/api/internal/live-audio",
  secret: process.env.LIVE_AUDIO_SECRET || "",
  timeoutMs: Number(process.env.LIVE_AUDIO_TIMEOUT_S || 10) * 1000,
  // 100 ms frames Node may buffer while Python is busy (4..300, default 40 = 4 s).
  bufferFrames: Number.parseInt(process.env.LIVE_AUDIO_BUFFER_FRAMES || "40", 10),
};
