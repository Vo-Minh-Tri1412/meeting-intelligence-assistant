import session from "express-session";
import RedisStore from "connect-redis"
import { getRedisClient } from "../config/redisConnect.js";
const redisClient = await getRedisClient();
const redisStore = redisClient
    ? new RedisStore({client: redisClient})
    : undefined;
const sessionMiddleware =session({
    store: redisStore,
    name: 'AuthCookie',
    credentials:true, 
    secret: process.env.SESSION_SECRET || "development-only-change-me",
    saveUninitialized: false,
    resave: false,
    cookie: { 
        maxAge: 6000000,
        sameSite: "lax"
    }
});
  
export default sessionMiddleware;
