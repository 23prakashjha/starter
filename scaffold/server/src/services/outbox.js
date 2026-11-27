import crypto from 'node:crypto';
import { config } from '../config.js';
import { getCollections } from '../db.js';
import { getRedis } from '../redis.js';
const instanceId = 'inst_' + crypto.randomBytes(6).toString('hex');
// Token bucket parameters matching Pigeon contract:
// Bucket capacity = 8, refills at 4 tokens / second.
const BUCKET_CAPACITY = 8;
const REFILL_RATE_PER_SEC = 4;
async function checkRateLimit(workspace) {
    const redis = getRedis();
    const now = Date.now();
    try {
        const result = await redis.eval(`local cooloff = redis.call('GET', KEYS[1])
       if cooloff and tonumber(cooloff) > tonumber(ARGV[1]) then return 0 end
       local key = KEYS[2]
       local tokens = tonumber(redis.call('HGET', key, 'tokens'))
       local last = tonumber(redis.call('HGET', key, 'last'))
       if not tokens then tokens = tonumber(ARGV[2]) end
       if not last then last = tonumber(ARGV[1]) end
       local elapsed = math.max(0, (tonumber(ARGV[1]) - last) / 1000)
       tokens = math.min(tonumber(ARGV[2]), tokens + elapsed * tonumber(ARGV[3]))
       if tokens < 1 then
         redis.call('HSET', key, 'tokens', tostring(tokens), 'last', tostring(ARGV[1]))
         redis.call('EXPIRE', key, 60)
         return 0
       end
       tokens = tokens - 1
       redis.call('HSET', key, 'tokens', tostring(tokens), 'last', tostring(ARGV[1]))
       redis.call('EXPIRE', key, 60)
       return 1`, 2, `pigeon_cooloff:${workspace}`, `pigeon_bucket:${workspace}`, String(now), String(BUCKET_CAPACITY), String(REFILL_RATE_PER_SEC));
        return Number(result) === 1;
    }
    catch {
        return true;
    }
}
async function setCoolOff(workspace, seconds) {
    const redis = getRedis();
    const until = Date.now() + Math.ceil(seconds * 1000);
    try {
        await redis.set(`pigeon_cooloff:${workspace}`, String(until), 'EX', Math.ceil(seconds) + 5);
    }
    catch { }
}
async function sendOutboundMessage(msg) {
    const apiKey = config.pigeon.apiKeys[msg.workspace];
    if (!apiKey) {
        console.error(`No Pigeon API key configured for workspace ${msg.workspace}`);
        return;
    }
    const { outboundMessages } = await getCollections();
    const url = `${config.pigeon.url}/v1/messages`;
    const body = {
        to: msg.contact,
        text: msg.text,
        client_ref: msg.client_ref,
    };
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
                'Idempotency-Key': msg.client_ref,
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15000),
        });
        if (res.status === 200) {
            const data = (await res.json().catch(() => ({})));
            await outboundMessages.updateOne({ workspace: msg.workspace, client_ref: msg.client_ref }, {
                $set: {
                    status: 'accepted',
                    pigeon_message_id: data.id,
                    locked_at: undefined,
                    locked_by: undefined,
                    updated_at: Date.now(),
                },
            });
        }
        else if (res.status === 429) {
            const retryAfterSec = parseFloat(res.headers.get('retry-after') || '2') || 2;
            await setCoolOff(msg.workspace, retryAfterSec + 0.2);
            // Re-queue message
            await outboundMessages.updateOne({ workspace: msg.workspace, client_ref: msg.client_ref }, {
                $set: {
                    status: 'queued',
                    locked_at: undefined,
                    locked_by: undefined,
                    updated_at: Date.now(),
                },
            });
        }
        else if (res.status === 503) {
            // Outage: back off for 1.5 seconds without flooding
            await setCoolOff(msg.workspace, 1.5);
            await outboundMessages.updateOne({ workspace: msg.workspace, client_ref: msg.client_ref }, {
                $set: {
                    status: 'queued',
                    locked_at: undefined,
                    locked_by: undefined,
                    updated_at: Date.now(),
                },
            });
        }
        else {
            // Other error status
            await outboundMessages.updateOne({ workspace: msg.workspace, client_ref: msg.client_ref }, {
                $set: {
                    status: 'failed',
                    locked_at: undefined,
                    locked_by: undefined,
                    updated_at: Date.now(),
                },
            });
        }
    }
    catch (err) {
        // Network error or timeout (possible outage or slow response)
        await setCoolOff(msg.workspace, 1.0);
        await outboundMessages.updateOne({ workspace: msg.workspace, client_ref: msg.client_ref }, {
            $set: {
                status: 'queued',
                locked_at: undefined,
                locked_by: undefined,
                updated_at: Date.now(),
            },
        });
    }
}
let workerRunning = false;
export async function processOutboxQueue() {
    if (workerRunning)
        return;
    workerRunning = true;
    try {
        const { outboundMessages } = await getCollections();
        const now = Date.now();
        // 1. Crash recovery: reclaim messages locked by killed instances (> 5 seconds old)
        await outboundMessages.updateMany({ status: 'in_flight', locked_at: { $lt: now - 5000 } }, { $set: { status: 'queued', locked_at: undefined, locked_by: undefined } });
        // 2. Process pending messages per workspace
        for (const workspace of ['ws_acme', 'ws_globex']) {
            const canSend = await checkRateLimit(workspace);
            if (!canSend)
                continue;
            // Atomically grab one queued message
            const doc = await outboundMessages.findOneAndUpdate({ workspace, status: 'queued' }, { $set: { status: 'in_flight', locked_at: Date.now(), locked_by: instanceId } }, { sort: { created_at: 1 }, returnDocument: 'after' });
            if (doc) {
                // Send asynchronously to avoid blocking the loop
                sendOutboundMessage(doc).catch((err) => console.error('Error sending outbound:', err));
            }
        }
    }
    catch (err) {
        console.error('Outbox cycle error:', err);
    }
    finally {
        workerRunning = false;
    }
}
export function startOutboxWorker() {
    setInterval(processOutboxQueue, 50);
}
