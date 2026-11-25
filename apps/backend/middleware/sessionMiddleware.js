import session from "express-session";
import RedisStore from "connect-redis"
import { getRedisClient } from "../config/redisConnect.js";
const configuredSecret = process.env.SESSION_SECRET || "";
if (process.env.NODE_ENV === "production" && (configuredSecret.length < 32 || configuredSecret.startsWith("development-only-"))) {
    throw new Error("SESSION_SECRET is required in production.");
}
const redisClient = await getRedisClient();
const redisStore = redisClient
    ? new RedisStore({client: redisClient})
    : undefined;
const sessionMiddleware =session({
    store: redisStore,
    name: 'AuthCookie',
    credentials:true, 
    secret: configuredSecret || "development-only-change-me",
    saveUninitialized: false,
    resave: false,
    cookie: { 
        maxAge: 6000000,
        secure: process.env.NODE_ENV === "production" ? true : "auto",
        sameSite: "lax"
    }
});
  
export default sessionMiddleware;
