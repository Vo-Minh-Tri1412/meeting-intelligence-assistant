import { createClient } from 'redis';

const client = createClient({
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