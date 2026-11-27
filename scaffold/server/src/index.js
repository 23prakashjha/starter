import express from 'express';
import { createServer } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { getDb } from './db.js';
import { setupWebSocket } from './services/ws.js';
import { startOutboxWorker } from './services/outbox.js';
import { handlePigeonWebhook } from './services/webhooks.js';
import { verifyGraderToken, handleGraderReset, handleGraderSnapshot, handleGraderReply, handleGraderClaim, } from './services/grader.js';
import { handleLogin, handleCallback, handleMe, handleLogout, } from './services/auth.js';
import { handleGetConversations, handleGetMessages, handleSendReply, handleClaimConversation, handleReleaseConversation, handleCloseConversation, handleReopenConversation, handleAddNote, handleSimulateInbound, } from './services/conversations.js';
const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webDist = path.resolve(__dirname, '../../web/dist');
// Capture raw body for webhook HMAC validation
app.use(express.json({
    verify: (req, _res, buf) => {
        req.rawBody = buf;
    },
}));
app.use(express.urlencoded({ extended: true }));
// CORS configuration for web frontend
app.use((req, res, next) => {
    const origin = req.headers.origin || config.webOrigin;
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-grader-token');
    if (req.method === 'OPTIONS') {
        return res.sendStatus(204);
    }
    next();
});
// Health check (Switchboard contract)
app.get('/healthz', (_req, res) => {
    res.json({ ok: true });
});
// Pigeon Webhooks
app.post('/webhooks/pigeon', handlePigeonWebhook);
// Check Harness endpoints (protected by x-grader-token)
app.post('/__grader/reset', verifyGraderToken, handleGraderReset);
app.get('/__grader/snapshot', verifyGraderToken, handleGraderSnapshot);
app.post('/__grader/reply', verifyGraderToken, handleGraderReply);
app.post('/__grader/claim', verifyGraderToken, handleGraderClaim);
// OpenID Connect Auth
app.get('/auth/login', handleLogin);
app.get('/auth/callback', handleCallback);
app.post('/auth/logout', handleLogout);
// App API
app.get('/api/me', handleMe);
app.get('/api/conversations', handleGetConversations);
app.get('/api/conversations/:contact/messages', handleGetMessages);
app.post('/api/conversations/:contact/reply', handleSendReply);
app.post('/api/conversations/:contact/claim', handleClaimConversation);
app.post('/api/conversations/:contact/release', handleReleaseConversation);
app.post('/api/conversations/:contact/close', handleCloseConversation);
app.post('/api/conversations/:contact/reopen', handleReopenConversation);
app.post('/api/conversations/:contact/notes', handleAddNote);
app.post('/api/simulate/inbound', handleSimulateInbound);
// Serve production frontend assets if built
if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api') ||
            req.path.startsWith('/auth') ||
            req.path.startsWith('/__grader') ||
            req.path.startsWith('/webhooks') ||
            req.path.startsWith('/healthz')) {
            return next();
        }
        res.sendFile(path.join(webDist, 'index.html'), (err) => {
            if (err)
                next();
        });
    });
}
// Create HTTP and WebSocket server
const server = createServer(app);
setupWebSocket(server);
// Start background outbox worker for reliable message sending
startOutboxWorker();
// Ensure DB connects on boot
getDb()
    .then(() => {
    console.log('[db] connected to MongoDB');
})
    .catch((err) => {
    console.warn('[db] initial connection deferred:', err.message);
});
server.listen(config.port, () => {
    console.log(`Switchboard server listening on http://localhost:${config.port}`);
});
