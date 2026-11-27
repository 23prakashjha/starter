# Switchboard — Shared Team Inbox

Switchboard is a multi-workspace customer-support inbox. Customers send messages
through the Pigeon simulator; support agents sign in through the mock OpenID
Connect provider, read conversations, claim them, reply, and leave internal
team notes.

The application is implemented in JavaScript: React 19 + Vite on the frontend,
and Node.js 22+ + Express on the backend. MongoDB stores application records;
Redis supports sessions, rate limiting, WebSocket sequence numbers, and
cross-instance event delivery.

> **Current limitations:** Team notes are stored and broadcast as plaintext;
> they are not end-to-end encrypted. The local grader validated the documented
> live/replay scenarios, but the browser does not yet implement robust automatic
> reconnect and race recovery. Billing and Elasticsearch are not implemented.

## Architecture

```text
Browser (React/Vite :5173)
  ├─ HTTP: /api/* and /auth/* ───────────────┐
  └─ WebSocket: /ws?workspace=... ──────────┤
                                             v
                                  Switchboard API (:4000)
                    ┌────────────────────────┼──────────────────────┐
                    v                        v                      v
                 MongoDB                  Redis             Pigeon (:4010)
           messages, inbox,          sessions, limits,       sends/status
           notes, sessions,          sequence, pub/sub       webhooks
           WebSocket events
                    ^
                    |
     Mock IdP (:4020) provides OIDC login
     Paybox (:4030) is available for the optional billing exercise
```

### Request and message flow

1. **Sign in:** `/auth/login` creates a PKCE verifier, challenge, and state,
   then redirects to the mock IdP. `/auth/callback` exchanges the authorization
   code and sets an HTTP-only `sb_session` cookie. The mock IdP's test-user
   selector can be opened directly, or a test user can be selected with
   `/auth/login?login=u_ben`.
2. **Receive a customer message:** Pigeon sends a signed webhook to
   `POST /webhooks/pigeon`. The server validates the timestamp and HMAC against
   the raw request body, deduplicates messages, writes the message and
   conversation to MongoDB, then broadcasts an event.
3. **Reply:** The app writes a queued outbound record. A background worker
   claims queued records, applies a workspace rate limit, and sends to Pigeon
   using the message's `client_ref` as its idempotency key. Pigeon later sends
   status webhooks.
4. **Update the inbox:** WebSocket events are scoped to a workspace. Events are
   persisted in MongoDB for replay and published through Redis for connections
   on other server instances.

### Code organization

| Path | Responsibility |
| --- | --- |
| `scaffold/server/src/index.js` | Express routes, middleware, health endpoint, static frontend serving, server startup |
| `scaffold/server/src/config.js` | Environment-based configuration |
| `scaffold/server/src/db.js` | Shared MongoDB connection and collection indexes |
| `scaffold/server/src/redis.js` | Redis clients |
| `scaffold/server/src/services/auth.js` | OIDC/PKCE flow and sessions |
| `scaffold/server/src/services/conversations.js` | Inbox, message, reply, assignment, note, close/reopen API handlers |
| `scaffold/server/src/services/webhooks.js` | Pigeon webhook verification and processing |
| `scaffold/server/src/services/outbox.js` | Durable outbound queue, rate limiting, retry and recovery |
| `scaffold/server/src/services/ws.js` | Authenticated, workspace-scoped WebSockets, event persistence and replay |
| `scaffold/server/src/services/grader.js` | Protected automated-check endpoints |
| `scaffold/web/src/` | React UI, entry point, and styles |
| `scaffold/web/vite.config.js` | Frontend development server and API/WebSocket proxy |
| `harness/` | Readiness checks, simulator launcher, and automated grader |
| `pigeon/`, `idp/`, `paybox/` | Local mock provider implementations |
| `docker-compose.yml` | MongoDB, Redis, and mock provider containers |
| `data/` | Local MongoDB files when using the no-Docker mock launcher |

### Supporting folders: keep at the project root

- **`harness/` — required for setup and verification.** It contains the doctor,
  no-Docker launcher, and automated grader. Root npm scripts and the grader
  expect it at this path.
- **`idp/` — required for local sign-in.** It implements the mock OpenID
  Connect provider used by the app and login checks.
- **`pigeon/` — required for the inbox workflow.** It simulates customers,
  accepts outbound replies, and sends signed message/status webhooks.
- **`paybox/` — optional for the core inbox, retained for the billing bonus.**
  It simulates subscriptions and payment events. The app does not currently
  implement billing, but the Docker setup, mock launcher, and bonus docs use it.

These are support services and test infrastructure, not Switchboard backend
source. Keep them at the root: the Docker mounts, root scripts, and grader
reference these paths directly. The application backend remains in
`scaffold/server/`, and the frontend remains in `scaffold/web/`.

## Features currently in the app

- OIDC login with PKCE and workspace membership from the user's claims.
- Workspace-scoped conversation lists and message threads.
- Search of the contact number and latest conversation preview; filters for all,
  assigned-to-me, and unassigned conversations.
- Claim and release actions with an atomic MongoDB claim.
- Customer replies with queued/sent/delivered/failed status.
- Internal team notes.
- Light/dark theme, canned replies, and a development-only simulated inbound
  message button.
- Backend close/reopen endpoints.

The close/reopen endpoints are not yet exposed as controls in the frontend.
Search currently does not search the full message history or use Elasticsearch.

## Run locally

### Requirements

- Node.js 22 or newer.
- Docker Desktop for the simplest setup, or MongoDB and Redis installed
  separately if you use the no-Docker option.
- Ports `27017`, `6379`, and `4010`–`4030` available as described below.

### Install

From the project root:

```sh
npm run scaffold:install
```

This installs dependencies in `scaffold/server` and `scaffold/web`.

### Start services

With Docker:

```sh
npm run up
npm run doctor
```

Without Docker:

```sh
npm run mocks
npm run doctor
```

The mock launcher starts Redis and the providers, and attempts to start MongoDB
if it is not already running and `mongod` is available. If MongoDB cannot be
started automatically, install/start it yourself and set `MONGO_URL`.

### Start the application

Run the backend and frontend in separate terminals:

```sh
npm run scaffold:server
npm run scaffold:web
```

Open [http://localhost:5173](http://localhost:5173). The Vite server proxies
API, authentication, health, and WebSocket requests to the backend on port
`4000`.

To build frontend assets for the backend's static-file handler:

```sh
npm --prefix scaffold/web run build
npm run start:server
```

Stop Docker services with `npm run down`. The mock launcher can be stopped with
Ctrl+C. Pigeon sends automatic sample messages by default; use `npm run quiet`
to stop the trickle and `npm run drizzle` to resume it.

## Local services

| Service | Port | Purpose |
| --- | ---: | --- |
| Switchboard API | 4000 | HTTP API, webhook endpoint, health, WebSocket |
| Vite frontend | 5173 | Browser app during development |
| Pigeon | 4010 | Simulated messaging provider |
| Mock IdP | 4020 | OIDC login and test users |
| Paybox | 4030 | Simulated payment provider; optional bonus |
| MongoDB | 27017 | Persistent application data |
| Redis | 6379 | Sessions, rate limiting, WebSocket coordination |
| Elasticsearch | 9200 | Optional container; not currently wired into app search |

## Login test users

There are no passwords. Open the app and choose a mock user.

| Name | `sub` | Workspace and role |
| --- | --- | --- |
| Asha Rao | `u_asha` | `ws_acme` — admin |
| Ben Ortiz | `u_ben` | `ws_acme` — agent |
| Chloe Martin | `u_chloe` | `ws_globex` — admin |
| Dev Patel | `u_dev` | `ws_globex` — agent |
| Eli Novak | `u_eli` | `ws_acme` and `ws_globex` — agent |

## HTTP and WebSocket API

User data routes require a session and check workspace membership.
Authentication routes manage the login flow; `/api/simulate/inbound` is a
development helper and currently does not require a session. The grader routes
instead require the grader token.

| Method and path | Purpose |
| --- | --- |
| `GET /healthz` | Liveness/health response |
| `GET /auth/login` | Start OIDC login; optional `?login=<test-sub>` selects a mock user |
| `GET /auth/callback` | Complete OIDC login |
| `POST /auth/logout` | Remove the current session |
| `GET /api/me` | Current user and workspace memberships |
| `GET /api/conversations?workspace=<id>` | List conversations for a member workspace |
| `GET /api/conversations/:contact/messages?workspace=<id>` | Read a conversation thread |
| `POST /api/conversations/:contact/reply` | Queue an outbound reply |
| `POST /api/conversations/:contact/claim` | Claim a conversation |
| `POST /api/conversations/:contact/release` | Release a conversation |
| `POST /api/conversations/:contact/close` | Close a conversation |
| `POST /api/conversations/:contact/reopen` | Reopen a conversation |
| `POST /api/conversations/:contact/notes` | Add an internal note |
| `POST /api/simulate/inbound` | Ask Pigeon to simulate a customer message |
| `POST /webhooks/pigeon` | Receive signed Pigeon events |

The WebSocket endpoint is `GET /ws?workspace=<id>`. It requires the same
session cookie and workspace membership as the HTTP API. A client may supply
`after=<seq>` to request persisted events after its last seen sequence number.
Frames carry a workspace sequence and event type, such as `message.inbound`,
`message.status`, and `conversation.assigned`.

Four `__grader` endpoints are also available for the automated harness. They
require `x-grader-token` to match `GRADER_TOKEN`; see
[`BRIEF.md`](./BRIEF.md) for request and response contracts.

## Data and configuration

MongoDB stores:

- `conversations` — workspace/contact, assignee, activity, and closed state.
- `inbound_messages` and `outbound_messages` — message content and status.
- `processed_events` — processed provider event identifiers.
- `ws_events` — persisted WebSocket event frames.
- `notes` — internal note content and metadata.
- `sessions` — session persistence fallback.

Redis is used for short-lived session and PKCE values, workspace send-rate
buckets/cool-off periods, WebSocket sequence numbers, and Pub/Sub. MongoDB also
stores sessions and WebSocket events for persistence.

Configuration is read from environment variables. Copy `.env.example` to
`.env` for local overrides; `.env` is ignored by Git and must not be committed.
Important variables include:

- App: `PORT`, `WEB_ORIGIN`, `GRADER_TOKEN`
- Data stores: `MONGO_URL`, `REDIS_URL`, `ELASTICSEARCH_URL`
- Pigeon: `PIGEON_URL`, `PIGEON_WEBHOOK_SECRET`, `PIGEON_KEY_WS_ACME`,
  `PIGEON_KEY_WS_GLOBEX`
- OIDC: `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`,
  `OIDC_REDIRECT_URI`
- Paybox bonus: `PAYBOX_URL`, `PAYBOX_SECRET_KEY`,
  `PAYBOX_PUBLISHABLE_KEY`, `PAYBOX_WEBHOOK_SECRET`

Defaults match the local simulators. They are development credentials, not
production secrets. The server reads `.env` from the project root if present.

## Tests and operational commands

```sh
npm run doctor                 # Check tools and service ports
npm run check                  # Automated Level 1 check
npm run check:full             # Levels 1, 2, 3, and 5; writes CHECK_REPORT.json
npm run check -- --levels 5    # Run selected level(s)
npm run inbound                # Trigger a sample inbound message
npm run chaos                  # Start Pigeon's chaos profile
npm run report                 # Show Pigeon's observed traffic
```

**Important:** stop your own server before running `npm run check` or
`npm run check:full`. The harness starts the app from `switchboard.json` and
uses port `4000`. It resets application and Pigeon test data. Save any local
test data you need first.

`CHECK_REPORT.json` records a full local run scoring 75/75 across Levels 1, 2,
3, and 5 (finished 2026-11-27). The report does not include Level 4, which is
reviewed separately and is not part of the local full-check command. The only
application changes since that run were frontend styling; the backend tested
by the report has not changed. The full check resets application and Pigeon
test data, so preserve anything needed before running it again.

## Known gaps and recommended next updates

1. **Harden auth and access:** validate the ID token's signature, issuer,
   audience, and expiration using the IdP's JWKS; separately verify the OAuth
   state against the login request. The current callback only decodes the
   token payload. Use secure cookie settings in HTTPS deployments, tighten
   production CORS/session policy, and protect or remove the unauthenticated
   inbound-simulation helper.
2. **Encrypt notes for real:** the current note handler stores plaintext in
   MongoDB and includes plaintext in WebSocket events. [`PROTOCOL.md`](./PROTOCOL.md)
   describes a proposed design, not an implemented feature. Implement client-side
   encryption, store ciphertext/IV/tag, and never broadcast plaintext if
   end-to-end confidentiality is required.
3. **Finish real-time recovery:** add client reconnect with backoff and its last
   seen sequence, handle replay/live-event races, and test cross-instance
   delivery under Redis and process failures.
4. **Complete inbox controls:** add close/reopen controls and a closed filter
   to the UI; add pagination and message-history search.
5. **Implement search:** connect Elasticsearch (or another search backend) and
   ensure all queries are constrained to the authenticated workspace.
6. **Implement billing only if needed:** Paybox is a simulator, but Switchboard
   currently has no billing UI, subscription persistence, or Paybox webhook
   handler. Follow [`PAYBOX.md`](./PAYBOX.md) and verify webhook signatures and
   idempotency before adding it.
7. **Add focused automated tests:** cover webhook signature/idempotency,
   concurrent claiming, outbox recovery, OIDC validation, workspace
   authorization, and WebSocket replay.

## More documentation

- [`START_HERE.md`](./START_HERE.md) — task/setup guide
- [`BRIEF.md`](./BRIEF.md) — product contract and grader expectations
- [`PIGEON.md`](./PIGEON.md) — messaging simulator behavior
- [`PAYBOX.md`](./PAYBOX.md) — optional billing simulator contract
- [`DECISIONS.md`](./DECISIONS.md) — implementation decisions and trade-offs
- [`SUBMISSION.md`](./SUBMISSION.md) — submission checklist
