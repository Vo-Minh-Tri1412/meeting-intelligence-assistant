import { createClient } from 'redis';
import './settings.js';
import { fixtureModeEnabled } from './fixtureMode.js';

/**
 * Reconnect policy for the session store connection.
 * - Before the first successful connection: give up (false) so the app falls back to the
 *   in-memory session store when Redis is not installed.
 * - After Redis was ready once: always retry with capped backoff. Giving up here would close
 *   the client forever and every later session read would fail, which disconnected every
 *   meeting socket at once.
 */
export function redisReconnectDelay(retries, everReady) {
        if (!everReady) return false;
        return Math.min(100 * 2 ** Math.min(retries, 6), 5000);
}

let everReady = false;
let lastErrorLog = 0;

const client = createClient({
        url: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
        // Fail fast while reconnecting instead of queueing session reads forever.
        disableOfflineQueue: true,
        socket: {
                reconnectStrategy: (retries) => redisReconnectDelay(retries, everReady),
        }
});
let connectionAttempt;

client.on('ready', () => {
        if (everReady) console.warn('[redis] session store reconnected');
        everReady = true;
});
client.on('error', (error) => {
        if (!everReady) return;
        const now = Date.now();
        if (now - lastErrorLog < 30000) return;
        lastErrorLog = now;
        console.warn(`[redis] session store connection problem: ${error?.message || error}`);
});


export const getRedisClient = async()=>{
        if (fixtureModeEnabled()) {
                return null;
        }
        if (client.isReady) {
                return client;
        }
        if (!connectionAttempt) {
                connectionAttempt = client.connect().catch(() => null);
        }
        const connectedClient = await connectionAttempt;
        connectionAttempt = undefined;
        return connectedClient && client.isReady ? client : null;
};
