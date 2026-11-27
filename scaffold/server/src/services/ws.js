import { WebSocketServer, WebSocket } from 'ws';
import { getRedis, getRedisSub } from '../redis.js';
import { getCollections } from '../db.js';
import { parseCookies, getSessionFromCookie } from './auth.js';
const localClients = new Set();
let wss;
let subInitialized = false;
export async function broadcastWsEvent(workspace, frameData) {
    const redis = getRedis();
    const { wsEvents } = await getCollections();
    let seq;
    try {
        seq = await redis.incr(`ws_seq:${workspace}`);
    }
    catch {
        const highest = await wsEvents.find({ workspace }).sort({ seq: -1 }).limit(1).toArray();
        seq = highest.length > 0 ? highest[0].seq + 1 : 1;
    }
    const frame = {
        seq,
        workspace,
        ...frameData,
    };
    try {
        await wsEvents.insertOne({ ...frame });
    }
    catch (err) {
        console.error('Failed to persist ws event:', err);
    }
    try {
        await redis.publish(`ws_pubsub:${workspace}`, JSON.stringify(frame));
    }
    catch {
        // If Redis pub/sub fails, deliver to local clients at least
        deliverToLocal(workspace, frame);
    }
    return frame;
}
function deliverToLocal(workspace, frame) {
    const payload = JSON.stringify(frame);
    for (const client of localClients) {
        if (client.workspace === workspace && client.ws.readyState === WebSocket.OPEN) {
            if (frame.seq > client.lastSentSeq) {
                client.lastSentSeq = frame.seq;
                try {
                    client.ws.send(payload);
                } catch (err) {
                    console.error('Failed to send to ws client:', err);
                }
            }
        }
    }
}
async function initRedisSub() {
    if (subInitialized)
        return;
    subInitialized = true;
    try {
        const sub = getRedisSub();
        await sub.psubscribe('ws_pubsub:*');
        sub.on('pmessage', (_pattern, channel, message) => {
            const workspace = channel.replace('ws_pubsub:', '');
            try {
                const frame = JSON.parse(message);
                deliverToLocal(workspace, frame);
            }
            catch (e) {
                console.error('Error parsing pubsub frame:', e);
            }
        });
    }
    catch (err) {
        console.warn('Could not initialize Redis PubSub for WebSockets, using local:', err);
    }
}
export function setupWebSocket(server) {
    wss = new WebSocketServer({ noServer: true });
    initRedisSub().catch(() => { });
    server.on('upgrade', async (req, socket, head) => {
        try {
            const url = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
            if (url.pathname !== '/ws') {
                socket.destroy();
                return;
            }
            const workspace = url.searchParams.get('workspace');
            if (!workspace) {
                socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
                socket.destroy();
                return;
            }
            const cookies = parseCookies(req.headers.cookie);
            const session = await getSessionFromCookie(cookies);
            if (!session) {
                socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
                socket.destroy();
                return;
            }
            const isMember = session.workspaces?.some((w) => w.id === workspace);
            if (!isMember) {
                socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
                socket.destroy();
                return;
            }
            const afterParam = url.searchParams.get('after');
            const afterSeq = afterParam !== null ? parseInt(afterParam, 10) : undefined;
            wss.handleUpgrade(req, socket, head, async (ws) => {
                const clientEntry = {
                    ws,
                    workspace,
                    lastSentSeq: afterSeq !== undefined && !isNaN(afterSeq) ? afterSeq : 0,
                };
                localClients.add(clientEntry);

                ws.on('close', () => {
                    localClients.delete(clientEntry);
                });
                ws.on('error', () => {
                    localClients.delete(clientEntry);
                });

                // If after=<seq> was specified, replay missed frames first
                if (afterSeq !== undefined && !isNaN(afterSeq)) {
                    try {
                        const { wsEvents } = await getCollections();
                        const missed = await wsEvents
                            .find({ workspace, seq: { $gt: afterSeq } })
                            .sort({ seq: 1 })
                            .toArray();
                        for (const f of missed) {
                            if (ws.readyState === WebSocket.OPEN && f.seq > clientEntry.lastSentSeq) {
                                clientEntry.lastSentSeq = f.seq;
                                ws.send(JSON.stringify(f));
                            }
                        }
                    }
                    catch (err) {
                        console.error('Error replaying missed frames:', err);
                    }
                }
            });
        }
        catch (err) {
            socket.destroy();
        }
    });
    return wss;
}
