import { config } from '../config.js';
import { getCollections } from '../db.js';
import { getRedis } from '../redis.js';
import { broadcastWsEvent } from './ws.js';
export function verifyGraderToken(req, res, next) {
    const token = req.headers['x-grader-token'];
    if (!token || token !== config.graderToken) {
        return res.status(401).json({ error: 'unauthorized_grader' });
    }
    next();
}
export async function handleGraderReset(req, res) {
    try {
        const { inboundMessages, outboundMessages, conversations, processedEvents, wsEvents, notes } = await getCollections();
        await Promise.all([
            inboundMessages.deleteMany({}),
            outboundMessages.deleteMany({}),
            conversations.deleteMany({}),
            processedEvents.deleteMany({}),
            wsEvents.deleteMany({}),
            notes.deleteMany({}),
        ]);
        // Clear relevant Redis keys
        try {
            const redis = getRedis();
            const keys = await redis.keys('pigeon_*');
            const wsKeys = await redis.keys('ws_seq:*');
            const allToDel = [...keys, ...wsKeys];
            if (allToDel.length > 0) {
                await redis.del(...allToDel);
            }
        }
        catch { }
        return res.status(200).json({ ok: true });
    }
    catch (err) {
        console.error('Grader reset error:', err);
        return res.status(500).json({ error: 'reset_failed', message: err.message });
    }
}
export async function handleGraderSnapshot(req, res) {
    try {
        const { inboundMessages, outboundMessages, conversations } = await getCollections();
        const workspaces = {};
        for (const ws of ['ws_acme', 'ws_globex']) {
            const wsContacts = {};
            const wsOutbound = {};
            // 1. Get all conversations in this workspace
            const allConvs = await conversations.find({ workspace: ws }).toArray();
            for (const conv of allConvs) {
                wsContacts[conv.contact] = {
                    inbound: [],
                    assignee: conv.assignee ?? null,
                };
            }
            // 2. Get all inbound messages sorted by occurred_at ASC
            const allInbound = await inboundMessages
                .find({ workspace: ws })
                .sort({ occurred_at: 1, received_at: 1 })
                .toArray();
            for (const msg of allInbound) {
                if (!wsContacts[msg.contact]) {
                    wsContacts[msg.contact] = {
                        inbound: [],
                        assignee: null,
                    };
                }
                if (!wsContacts[msg.contact].inbound.includes(msg.message_id)) {
                    wsContacts[msg.contact].inbound.push(msg.message_id);
                }
            }
            // 3. Get all outbound messages
            const allOutbound = await outboundMessages.find({ workspace: ws }).toArray();
            for (const out of allOutbound) {
                wsOutbound[out.client_ref] = out.status;
            }
            workspaces[ws] = {
                contacts: wsContacts,
                outbound: wsOutbound,
            };
        }
        return res.status(200).json({ workspaces });
    }
    catch (err) {
        console.error('Grader snapshot error:', err);
        return res.status(500).json({ error: 'snapshot_failed', message: err.message });
    }
}
export async function handleGraderReply(req, res) {
    const { workspace, contact, text, client_ref } = req.body || {};
    const knownWorkspaces = ['ws_acme', 'ws_globex'];
    if (!workspace || !knownWorkspaces.includes(workspace)) {
        return res.status(400).json({ error: 'invalid_workspace' });
    }
    if (!contact || !client_ref) {
        return res.status(400).json({ error: 'missing_fields' });
    }
    try {
        const { outboundMessages, conversations } = await getCollections();
        // Idempotent upsert of outbound message
        await outboundMessages.updateOne({ workspace, client_ref }, {
            $setOnInsert: {
                workspace,
                contact,
                client_ref,
                text: text ?? '',
                status: 'queued',
                created_at: Date.now(),
                updated_at: Date.now(),
                attempts: 0,
            },
        }, { upsert: true });
        // Ensure conversation exists
        await conversations.updateOne({ workspace, contact }, {
            $set: { updated_at: Date.now() },
            $setOnInsert: {
                workspace,
                contact,
                assignee: null,
                last_activity_at: new Date().toISOString(),
                created_at: Date.now(),
                closed: false,
            },
        }, { upsert: true });
        return res.status(202).json({ ok: true, client_ref, status: 'queued' });
    }
    catch (err) {
        console.error('Grader reply error:', err);
        return res.status(500).json({ error: 'reply_failed' });
    }
}
export async function handleGraderClaim(req, res) {
    const { workspace, contact, agent } = req.body || {};
    const knownWorkspaces = ['ws_acme', 'ws_globex'];
    if (!workspace || !knownWorkspaces.includes(workspace)) {
        return res.status(400).json({ error: 'invalid_workspace' });
    }
    if (!contact || !agent) {
        return res.status(400).json({ error: 'missing_fields' });
    }
    try {
        const { conversations } = await getCollections();
        // Atomic claim check
        // If not claimed or held by same agent -> claim
        try {
            const result = await conversations.findOneAndUpdate({
                workspace,
                contact,
                $or: [{ assignee: null }, { assignee: agent }],
            }, {
                $set: { assignee: agent, updated_at: Date.now() },
                $setOnInsert: {
                    workspace,
                    contact,
                    last_activity_at: new Date().toISOString(),
                    created_at: Date.now(),
                    closed: false,
                },
            }, { upsert: true, returnDocument: 'after' });
            if (result && result.assignee === agent) {
                // Broadcast assignment change on WebSocket
                await broadcastWsEvent(workspace, {
                    type: 'conversation.assigned',
                    contact,
                    assignee: agent,
                });
                return res.status(200).json({ ok: true, assignee: agent });
            }
        }
        catch (e) {
            if (e.code === 11000) {
                // Duplicate key during concurrent upsert race
            }
        }
        // If we reach here, check who currently holds it
        const existing = await conversations.findOne({ workspace, contact });
        if (existing && existing.assignee === agent) {
            return res.status(200).json({ ok: true, assignee: agent });
        }
        return res.status(409).json({ error: 'already_claimed', assignee: existing?.assignee || null });
    }
    catch (err) {
        console.error('Grader claim error:', err);
        return res.status(500).json({ error: 'claim_failed' });
    }
}
