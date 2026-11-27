import crypto from 'node:crypto';
import { getCollections } from '../db.js';
import { parseCookies, getSessionFromCookie } from './auth.js';
import { broadcastWsEvent } from './ws.js';
import { config } from '../config.js';
async function authenticateRequest(req, res, targetWorkspace) {
    const cookies = parseCookies(req.headers.cookie);
    const session = await getSessionFromCookie(cookies);
    if (!session) {
        res.status(401).json({ error: 'unauthorized', message: 'Session required' });
        return null;
    }
    if (targetWorkspace) {
        const isMember = session.workspaces?.some((w) => w.id === targetWorkspace);
        if (!isMember) {
            res.status(403).json({ error: 'forbidden', message: 'User is not a member of this workspace' });
            return null;
        }
    }
    return session;
}
export async function handleGetConversations(req, res) {
    const workspace = req.query.workspace || '';
    if (!workspace) {
        return res.status(400).json({ error: 'missing_workspace' });
    }
    const session = await authenticateRequest(req, res, workspace);
    if (!session)
        return;
    try {
        const { conversations, inboundMessages, outboundMessages } = await getCollections();
        const convList = await conversations
            .find({ workspace })
            .sort({ last_activity_at: -1, updated_at: -1 })
            .toArray();
        // Enrich conversations with recent message and counts
        const enriched = await Promise.all(convList.map(async (conv) => {
            const lastInbound = await inboundMessages
                .find({ workspace, contact: conv.contact })
                .sort({ occurred_at: -1 })
                .limit(1)
                .toArray();
            const lastOutbound = await outboundMessages
                .find({ workspace, contact: conv.contact })
                .sort({ created_at: -1 })
                .limit(1)
                .toArray();
            let latestPreview = '';
            let latestTime = conv.last_activity_at;
            if (lastInbound[0] && lastOutbound[0]) {
                const inTime = new Date(lastInbound[0].occurred_at).getTime();
                const outTime = lastOutbound[0].created_at;
                if (inTime >= outTime) {
                    latestPreview = lastInbound[0].text;
                    latestTime = lastInbound[0].occurred_at;
                }
                else {
                    latestPreview = `You: ${lastOutbound[0].text}`;
                    latestTime = new Date(lastOutbound[0].created_at).toISOString();
                }
            }
            else if (lastInbound[0]) {
                latestPreview = lastInbound[0].text;
                latestTime = lastInbound[0].occurred_at;
            }
            else if (lastOutbound[0]) {
                latestPreview = `You: ${lastOutbound[0].text}`;
                latestTime = new Date(lastOutbound[0].created_at).toISOString();
            }
            const totalInbound = await inboundMessages.countDocuments({ workspace, contact: conv.contact });
            const totalOutbound = await outboundMessages.countDocuments({ workspace, contact: conv.contact });
            return {
                contact: conv.contact,
                assignee: conv.assignee,
                last_activity_at: latestTime,
                preview: latestPreview || 'No messages yet',
                closed: !!conv.closed,
                inboundCount: totalInbound,
                outboundCount: totalOutbound,
            };
        }));
        return res.json({ conversations: enriched });
    }
    catch (err) {
        console.error('Error fetching conversations:', err);
        return res.status(500).json({ error: 'fetch_failed' });
    }
}
export async function handleGetMessages(req, res) {
    const contact = req.params.contact;
    const workspace = req.query.workspace || '';
    const session = await authenticateRequest(req, res, workspace);
    if (!session)
        return;
    try {
        const { inboundMessages, outboundMessages, notes, conversations } = await getCollections();
        const [inbound, outbound, noteList, conv] = await Promise.all([
            inboundMessages.find({ workspace, contact }).sort({ occurred_at: 1 }).toArray(),
            outboundMessages.find({ workspace, contact }).sort({ created_at: 1 }).toArray(),
            notes.find({ workspace, contact }).sort({ created_at: 1 }).toArray(),
            conversations.findOne({ workspace, contact }),
        ]);
        // Format all events into a unified chronological thread
        const items = [];
        for (const msg of inbound) {
            items.push({
                id: msg.message_id,
                direction: 'inbound',
                type: 'message',
                text: msg.text,
                sender: contact,
                timestamp: msg.occurred_at,
                timeMs: new Date(msg.occurred_at).getTime(),
            });
        }
        for (const msg of outbound) {
            items.push({
                id: msg.client_ref,
                direction: 'outbound',
                type: 'message',
                text: msg.text,
                sender: 'You',
                client_ref: msg.client_ref,
                status: msg.status,
                timestamp: new Date(msg.created_at).toISOString(),
                timeMs: msg.created_at,
            });
        }
        for (const note of noteList) {
            items.push({
                id: note._id.toString(),
                type: 'note',
                direction: 'internal',
                text: note.text,
                author: note.author,
                timestamp: new Date(note.created_at).toISOString(),
                timeMs: note.created_at,
            });
        }
        items.sort((a, b) => a.timeMs - b.timeMs);
        return res.json({
            contact,
            assignee: conv?.assignee || null,
            closed: !!conv?.closed,
            messages: items,
        });
    }
    catch (err) {
        console.error('Error fetching messages:', err);
        return res.status(500).json({ error: 'fetch_messages_failed' });
    }
}
export async function handleSendReply(req, res) {
    const contact = req.params.contact;
    const { workspace, text, client_ref } = req.body || {};
    const session = await authenticateRequest(req, res, workspace);
    if (!session)
        return;
    if (!text || !contact) {
        return res.status(400).json({ error: 'missing_fields' });
    }
    const ref = client_ref || 'reply_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex');
    try {
        const { outboundMessages, conversations } = await getCollections();
        await outboundMessages.updateOne({ workspace, client_ref: ref }, {
            $setOnInsert: {
                workspace,
                contact,
                client_ref: ref,
                text,
                status: 'queued',
                created_at: Date.now(),
                updated_at: Date.now(),
                attempts: 0,
            },
        }, { upsert: true });
        await conversations.updateOne({ workspace, contact }, {
            $set: { updated_at: Date.now(), last_activity_at: new Date().toISOString() },
            $setOnInsert: { workspace, contact, assignee: session.sub, created_at: Date.now(), closed: false },
        }, { upsert: true });
        // Broadcast status
        await broadcastWsEvent(workspace, {
            type: 'message.status',
            contact,
            client_ref: ref,
            status: 'queued',
        });
        return res.status(202).json({ ok: true, client_ref: ref, status: 'queued' });
    }
    catch (err) {
        console.error('Send reply error:', err);
        return res.status(500).json({ error: 'reply_error' });
    }
}
export async function handleClaimConversation(req, res) {
    const contact = req.params.contact;
    const { workspace } = req.body || {};
    const session = await authenticateRequest(req, res, workspace);
    if (!session)
        return;
    const agent = session.sub;
    try {
        const { conversations } = await getCollections();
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
            await broadcastWsEvent(workspace, {
                type: 'conversation.assigned',
                contact,
                assignee: agent,
            });
            return res.json({ ok: true, assignee: agent });
        }
        const current = await conversations.findOne({ workspace, contact });
        if (current && current.assignee === agent) {
            return res.json({ ok: true, assignee: agent });
        }
        return res.status(409).json({ error: 'already_claimed', assignee: current?.assignee || null });
    }
    catch (err) {
        console.error('Claim conversation error:', err);
        return res.status(500).json({ error: 'claim_error' });
    }
}
export async function handleReleaseConversation(req, res) {
    const contact = req.params.contact;
    const { workspace } = req.body || {};
    const session = await authenticateRequest(req, res, workspace);
    if (!session)
        return;
    try {
        const { conversations } = await getCollections();
        const conv = await conversations.findOne({ workspace, contact });
        if (!conv) {
            return res.status(404).json({ error: 'not_found' });
        }
        // Only current holder or admin can release
        const userRole = session.workspaces?.find((w) => w.id === workspace)?.role;
        if (conv.assignee && conv.assignee !== session.sub && userRole !== 'admin') {
            return res.status(403).json({ error: 'cannot_release_others_conversation' });
        }
        await conversations.updateOne({ workspace, contact }, { $set: { assignee: null, updated_at: Date.now() } });
        await broadcastWsEvent(workspace, {
            type: 'conversation.assigned',
            contact,
            assignee: null,
        });
        return res.json({ ok: true, assignee: null });
    }
    catch (err) {
        console.error('Release conversation error:', err);
        return res.status(500).json({ error: 'release_error' });
    }
}
export async function handleCloseConversation(req, res) {
    const contact = req.params.contact;
    const { workspace } = req.body || {};
    const session = await authenticateRequest(req, res, workspace);
    if (!session)
        return;
    try {
        const { conversations } = await getCollections();
        await conversations.updateOne({ workspace, contact }, {
            $set: { closed: true, updated_at: Date.now() },
            $setOnInsert: {
                workspace,
                contact,
                assignee: null,
                last_activity_at: new Date().toISOString(),
                created_at: Date.now(),
            },
        }, { upsert: true });
        await broadcastWsEvent(workspace, {
            type: 'conversation.closed',
            contact,
            closed: true,
        });
        return res.json({ ok: true, closed: true });
    }
    catch (err) {
        console.error('Close conversation error:', err);
        return res.status(500).json({ error: 'close_failed' });
    }
}
export async function handleReopenConversation(req, res) {
    const contact = req.params.contact;
    const { workspace } = req.body || {};
    const session = await authenticateRequest(req, res, workspace);
    if (!session)
        return;
    try {
        const { conversations } = await getCollections();
        await conversations.updateOne({ workspace, contact }, {
            $set: { closed: false, updated_at: Date.now() },
            $setOnInsert: {
                workspace,
                contact,
                assignee: null,
                last_activity_at: new Date().toISOString(),
                created_at: Date.now(),
            },
        }, { upsert: true });
        await broadcastWsEvent(workspace, {
            type: 'conversation.closed',
            contact,
            closed: false,
        });
        return res.json({ ok: true, closed: false });
    }
    catch (err) {
        console.error('Reopen conversation error:', err);
        return res.status(500).json({ error: 'reopen_failed' });
    }
}
export async function handleAddNote(req, res) {
    const contact = req.params.contact;
    const { workspace, text } = req.body || {};
    const session = await authenticateRequest(req, res, workspace);
    if (!session)
        return;
    if (!text) {
        return res.status(400).json({ error: 'missing_text' });
    }
    try {
        const { notes } = await getCollections();
        const doc = {
            workspace,
            contact,
            author: session.name || session.sub,
            text,
            created_at: Date.now(),
        };
        await notes.insertOne(doc);
        // Broadcast on WebSocket
        await broadcastWsEvent(workspace, {
            type: 'conversation.note',
            contact,
            author: doc.author,
            text,
        });
        return res.json({ ok: true, note: doc });
    }
    catch (err) {
        console.error('Add note error:', err);
        return res.status(500).json({ error: 'add_note_failed' });
    }
}
export async function handleSimulateInbound(req, res) {
    const { workspace, contact, text } = req.body || {};
    const ws = workspace || 'ws_acme';
    const from = contact || '+14155550101';
    const msgText = text || 'Hello! Checking my order status.';
    try {
        const response = await fetch(`${config.pigeon.url}/v1/simulate/inbound`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ workspace: ws, from, text: msgText }),
        });
        if (response.ok) {
            const data = await response.json();
            return res.json({ ok: true, simulated: data });
        }
        else {
            const err = await response.text();
            return res.status(500).json({ error: 'simulate_failed', detail: err });
        }
    }
    catch (err) {
        return res.status(500).json({ error: 'simulate_error', message: err.message });
    }
}
