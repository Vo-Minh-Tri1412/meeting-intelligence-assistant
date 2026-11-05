import { createClient } from 'redis';
import './settings.js';

const client = createClient({
        url: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
        socket: {
                reconnectStrategy: false
        }
});
let connectionAttempt;

client.on('error', () => {});


export const getRedisClient = async()=>{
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
