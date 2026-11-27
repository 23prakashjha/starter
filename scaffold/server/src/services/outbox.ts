import crypto from 'node:crypto';
import { config } from '../config.js';
import { getCollections } from '../db.js';
import { getRedis } from '../redis.js';
import type { OutboundMessage } from '../types.js';

const instanceId = 'inst_' + crypto.randomBytes(6).toString('hex');

// Token bucket parameters matching Pigeon contract:
// Bucket capacity = 8, refills at 4 tokens / second.
const BUCKET_CAPACITY = 8;
const REFILL_RATE_PER_SEC = 4;

async function checkRateLimit(workspace: string): Promise<boolean> {
  const redis = getRedis();
  const now = Date.now();

  try {
    // 1. Check if we are inside a Retry-After or outage cool-off window
    const coolOffUntil = await redis.get(`pigeon_cooloff:${workspace}`);
    if (coolOffUntil && parseInt(coolOffUntil, 10) > now) {
      return false;
    }

    // 2. Token bucket check
    const bucketKey = `pigeon_bucket:${workspace}`;
    const raw = await redis.get(bucketKey);
    let tokens = BUCKET_CAPACITY;
    let lastRefill = now;

    if (raw) {
      const data = JSON.parse(raw);
      const elapsedSec = (now - data.lastRefill) / 1000;
      tokens = Math.min(BUCKET_CAPACITY, data.tokens + elapsedSec * REFILL_RATE_PER_SEC);
      lastRefill = now;
    }

    if (tokens >= 1) {
      tokens -= 1;
      await redis.set(bucketKey, JSON.stringify({ tokens, lastRefill }), 'EX', 60);
      return true;
    }
    return false;
  } catch {
    // If Redis is temporarily unreachable, allow gentle processing
    return true;
  }
}

async function setCoolOff(workspace: string, seconds: number) {
  const redis = getRedis();
  const until = Date.now() + Math.ceil(seconds * 1000);
  try {
    await redis.set(`pigeon_cooloff:${workspace}`, String(until), 'EX', Math.ceil(seconds) + 5);
  } catch {}
}

async function sendOutboundMessage(msg: OutboundMessage) {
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
      const data = (await res.json().catch(() => ({}))) as any;
      await outboundMessages.updateOne(
        { workspace: msg.workspace, client_ref: msg.client_ref },
        {
          $set: {
            status: 'accepted',
            pigeon_message_id: data.id,
            locked_at: undefined,
            locked_by: undefined,
            updated_at: Date.now(),
          },
        }
      );
    } else if (res.status === 429) {
      const retryAfterSec = parseFloat(res.headers.get('retry-after') || '2') || 2;
      await setCoolOff(msg.workspace, retryAfterSec + 0.2);

      // Re-queue message
      await outboundMessages.updateOne(
        { workspace: msg.workspace, client_ref: msg.client_ref },
        {
          $set: {
            status: 'queued',
            locked_at: undefined,
            locked_by: undefined,
            updated_at: Date.now(),
          },
        }
      );
    } else if (res.status === 503) {
      // Outage: back off for 1.5 seconds without flooding
      await setCoolOff(msg.workspace, 1.5);

      await outboundMessages.updateOne(
        { workspace: msg.workspace, client_ref: msg.client_ref },
        {
          $set: {
            status: 'queued',
            locked_at: undefined,
            locked_by: undefined,
            updated_at: Date.now(),
          },
        }
      );
    } else {
      // Other error status
      await outboundMessages.updateOne(
        { workspace: msg.workspace, client_ref: msg.client_ref },
        {
          $set: {
            status: 'failed',
            locked_at: undefined,
            locked_by: undefined,
            updated_at: Date.now(),
          },
        }
      );
    }
  } catch (err: any) {
    // Network error or timeout (possible outage or slow response)
    await setCoolOff(msg.workspace, 1.0);
    await outboundMessages.updateOne(
      { workspace: msg.workspace, client_ref: msg.client_ref },
      {
        $set: {
          status: 'queued',
          locked_at: undefined,
          locked_by: undefined,
          updated_at: Date.now(),
        },
      }
    );
  }
}

let workerRunning = false;

export async function processOutboxQueue() {
  if (workerRunning) return;
  workerRunning = true;

  try {
    const { outboundMessages } = await getCollections();
    const now = Date.now();

    // 1. Crash recovery: reclaim messages locked by killed instances (> 5 seconds old)
    await outboundMessages.updateMany(
      { status: 'in_flight', locked_at: { $lt: now - 5000 } },
      { $set: { status: 'queued', locked_at: undefined, locked_by: undefined } }
    );

    // 2. Process pending messages per workspace
    for (const workspace of ['ws_acme', 'ws_globex']) {
      const canSend = await checkRateLimit(workspace);
      if (!canSend) continue;

      // Atomically grab one queued message
      const doc = await outboundMessages.findOneAndUpdate(
        { workspace, status: 'queued' },
        { $set: { status: 'in_flight', locked_at: Date.now(), locked_by: instanceId } },
        { sort: { created_at: 1 }, returnDocument: 'after' }
      );

      if (doc) {
        // Send asynchronously to avoid blocking the loop
        sendOutboundMessage(doc).catch((err) => console.error('Error sending outbound:', err));
      }
    }
  } catch (err) {
    console.error('Outbox cycle error:', err);
  } finally {
    workerRunning = false;
  }
}

export function startOutboxWorker() {
  setInterval(processOutboxQueue, 50);
}
