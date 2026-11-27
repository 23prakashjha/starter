# Decisions

## What I built

Switchboard is a JavaScript application with a React/Vite inbox and an Express
API. MongoDB stores conversations and messages; Redis provides distributed
session/rate-limit state and WebSocket coordination. The webhook path verifies
Pigeon's signature and timestamp, deduplicates events, and updates message
status. Replies are queued in MongoDB and sent by an outbox worker. Conversation
claims use atomic database updates. WebSockets are workspace-authorized and
support sequence-based replay.

## What I cut and assumed

I kept the supplied harness and mock services because the start scripts and
grader depend on them. I did not implement billing or Elasticsearch search.
The inbox search covers contacts and the latest preview, not full message
history. Close/reopen exists in the API but is not exposed in the UI. I assumed
the mock IdP and provider secrets are development-only; this is not configured
for production identity or deployment.

## Known limitations

Notes are plaintext in MongoDB and WebSocket frames; `PROTOCOL.md` is a proposal
only, not implemented encryption. The current authentication callback decodes
the mock ID token but does not validate its signature with JWKS. The browser
does not yet implement automatic reconnect/backoff or fully handle live/replay
races. Local `CHECK_REPORT.json` records 75/75 for Levels 1, 2, 3, and 5; Level
4 is a separate written review and is not covered by that score. The full check
resets application and Pigeon test data.
