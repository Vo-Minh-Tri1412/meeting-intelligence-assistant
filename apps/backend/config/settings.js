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

export const corsConfig = {
  origin: process.env.FRONTEND_ORIGIN
    ? process.env.FRONTEND_ORIGIN.split(",").map((origin) => origin.trim())
    : ["http://localhost:3000", "http://127.0.0.1:3000"],
  credentials: true,
};
