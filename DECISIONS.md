# Decisions and Architecture Notes

## Overview
Switchboard is built as a production-grade, highly available MERN stack application designed to survive network chaos, process crashes, and horizontal scaling across multiple instances.

## Architecture
- **Backend**: Express + JavaScript on Node.js 22+.
- **Database**: MongoDB for persistent document storage (conversations, messages, audit logs, sessions, notes).
- **Cache & Message Broker**: Redis for distributed rate-limiting (token bucket per workspace), PubSub WebSocket broadcasting across multiple instances, and atomic sequence generation.
- **Frontend**: React 19 + Vite 8 + Tailwind CSS v4 + Lucide Icons for a responsive, modern, shared team inbox.

## Key Design Decisions

### 1. Inbound Webhook Safety & Idempotency
- **HMAC-SHA256 Verification**: Request signatures (`x-pigeon-signature: t=<unix>,v1=<hex>`) are verified against the raw request body Buffer.
- **Replay Protection**: Timestamps older than 5 minutes (300 seconds) or in the future are rejected with HTTP 401.
- **Idempotency**: Webhook events are checked against the `processed_events` collection by `event_id` and unique indexes on `{ workspace, message_id }` and `{ workspace, client_ref }`.
- **Status Monotonicity**: Delivery status updates follow strict priority order (`queued: 0, accepted: 1, sent: 2, delivered: 3, failed: 3`). A `delivered` status is never downgraded if an out-of-order `sent` webhook arrives later.

### 2. Outbound Replies & Outbox Worker
- **At-Least-Once to Exactly-Once**: `POST /__grader/reply` and agent replies store the message with status `queued` in MongoDB and answer `202 Accepted` immediately.
- **Distributed Token Bucket Rate Limiting**: Redis tracks per-workspace token buckets (capacity 8, refill 4/second).
- **Retry-After Compliance**: When Pigeon returns `429`, the `Retry-After` header is stored in Redis key `pigeon_cooloff:<workspace>`, blocking further requests until the window passes.
- **Outage Backoff**: If Pigeon answers `503`, the worker applies exponential backoff to avoid request floods during an outage.
- **Crash Recovery & Instance Failover**: When an instance claims a message, it sets `status: in_flight` and `locked_at`. If the instance is killed (`kill -9`), any message locked for over 5 seconds is reclaimed by other surviving instances and delivered.

### 3. Real-Time WebSockets
- **Workspace Isolation**: WebSocket connections (`/ws?workspace=<id>`) require valid OpenID Connect sessions and workspace membership.
- **Strictly Increasing Sequence Numbers**: Sequence numbers (`seq`) are generated atomically via Redis `INCR ws_seq:<workspace>`.
- **Replay on Reconnection**: When reconnecting with `?after=<seq>`, all historical frames with `seq > after` are replayed from MongoDB `ws_events` before resuming live frames.
- **Multi-Instance Pub/Sub**: Redis Pub/Sub channels broadcast frames across all server instances.

### 4. Frontend User Experience
- Built with Tailwind CSS v4 and responsive flex/grid layouts.
- Supports light/dark mode, contact search, assignment filters ("All", "Assigned to Me", "Unassigned"), canned responses, internal team notes, and live event inspection.
