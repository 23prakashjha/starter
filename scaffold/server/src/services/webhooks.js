import crypto from 'node:crypto';
import { config } from '../config.js';
import { getCollections } from '../db.js';
import { broadcastWsEvent } from './ws.js';
const STATUS_PRIORITY = {
    queued: 0,
    in_flight: 1,
    accepted: 2,
    sent: 3,
    delivered: 4,
    failed: 4,
};
export async function handlePigeonWebhook(req, res) {
    try {
        const rawBody = req.rawBody;
        const rawString = rawBody ? rawBody.toString('utf8') : JSON.stringify(req.body || {});
        const sigHeader = (req.headers['x-pigeon-signature'] || '');
        const eventIdHeader = (req.headers['x-pigeon-event-id'] || '');
        if (!sigHeader) {
            return res.status(401).json({ error: 'missing_signature' });
        }
        // Header format: t=<unix seconds>,v1=<hex>
        const match = sigHeader.match(/^t=(\d+),v1=([a-fA-F0-9]+)$/);
        if (!match) {
            return res.status(401).json({ error: 'malformed_signature' });
        }
        const t = parseInt(match[1], 10);
        const v1 = match[2].toLowerCase();
        // Timestamp check: rejects if more than 5 minutes old (300 seconds)
        const nowSec = Math.floor(Date.now() / 1000);
        if (Math.abs(nowSec - t) > 300) {
            return res.status(401).json({ error: 'stale_timestamp' });
        }
        // HMAC verification
        const expectedMac = crypto
            .createHmac('sha256', config.pigeon.webhookSecret)
            .update(`${t}.${rawString}`)
            .digest('hex')
            .toLowerCase();
        if (v1 !== expectedMac) {
            return res.status(401).json({ error: 'invalid_signature' });
        }
        let payload = req.body;
        if (typeof payload === 'string') {
            try {
                payload = JSON.parse(payload);
            }
            catch {
                return res.status(400).json({ error: 'invalid_json' });
            }
        }
        if (!payload || typeof payload !== 'object') {
            return res.status(400).json({ error: 'invalid_body' });
        }
        const { id: payloadEventId, type: eventType, workspace, occurred_at, data } = payload;
        const eventId = eventIdHeader || payloadEventId;
        // Check workspace
        const knownWorkspaces = ['ws_acme', 'ws_globex'];
        if (!workspace || !knownWorkspaces.includes(workspace)) {
            return res.status(200).json({ status: 'ignored_unknown_workspace' });
        }
        const { processedEvents, inboundMessages, outboundMessages, conversations } = await getCollections();
        // Idempotency check on eventId
        if (eventId) {
            const alreadyProcessed = await processedEvents.findOne({ event_id: eventId });
            if (alreadyProcessed) {
                return res.status(200).json({ status: 'already_processed' });
            }
        }
        if (eventType === 'message.inbound') {
            if (!data || !data.message_id || !data.from) {
                return res.status(200).json({ status: 'missing_data' });
            }
            const { message_id, from, text } = data;
            // Check duplicate message_id
            const existing = await inboundMessages.findOne({ workspace, message_id });
            if (!existing) {
                await inboundMessages.insertOne({
                    workspace,
                    contact: from,
                    message_id,
                    text: text ?? '',
                    occurred_at: occurred_at || new Date().toISOString(),
                    received_at: Date.now(),
                });
                // Upsert conversation
                await conversations.updateOne({ workspace, contact: from }, {
                    $set: { last_activity_at: occurred_at || new Date().toISOString(), updated_at: Date.now() },
                    $setOnInsert: { workspace, contact: from, assignee: null, created_at: Date.now(), closed: false },
                }, { upsert: true });
                // Broadcast to WebSocket clients
                await broadcastWsEvent(workspace, {
                    type: 'message.inbound',
                    contact: from,
                    message_id,
                    text: text ?? '',
                    occurred_at: occurred_at || new Date().toISOString(),
                });
            }
        }
        else if (eventType === 'message.status') {
            if (!data || !data.client_ref || !data.status) {
                return res.status(200).json({ status: 'ignored_missing_status_data' });
            }
            const { client_ref, status, message_id } = data;
            const target = await outboundMessages.findOne({ workspace, client_ref });
            if (!target) {
                // Unknown client_ref - PIGEON.md rule: answer 2xx and ignore
                return res.status(200).json({ status: 'ignored_unknown_client_ref' });
            }
            const currentPri = STATUS_PRIORITY[target.status] ?? 0;
            const newPri = STATUS_PRIORITY[status] ?? 0;
            // Only advance status (e.g. do not downgrade delivered -> sent)
            if (newPri >= currentPri) {
                await outboundMessages.updateOne({ workspace, client_ref }, {
                    $set: {
                        status: status,
                        ...(message_id ? { pigeon_message_id: message_id } : {}),
                        updated_at: Date.now(),
                    },
                });
                // Broadcast on WebSocket
                await broadcastWsEvent(workspace, {
                    type: 'message.status',
                    contact: target.contact,
                    client_ref,
                    status,
                });
            }
        }
        else {
            // Unknown event type - answer 200 and ignore
            return res.status(200).json({ status: 'ignored_unknown_type' });
        }
        if (eventId) {
            await processedEvents.updateOne({ event_id: eventId }, { $set: { event_id: eventId, processed_at: Date.now() } }, { upsert: true });
        }
        return res.status(200).json({ ok: true });
    }
    catch (err) {
        console.error('Webhook error:', err);
        return res.status(500).json({ error: 'internal_error' });
    }
}
