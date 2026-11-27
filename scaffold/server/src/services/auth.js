import crypto from 'node:crypto';
import { config } from '../config.js';
import { getCollections } from '../db.js';
import { getRedis } from '../redis.js';
const SESSION_COOKIE_NAME = 'sb_session';
const PKCE_COOKIE_NAME = 'sb_pkce';
export function parseCookies(cookieHeader) {
    const list = {};
    if (!cookieHeader)
        return list;
    for (const part of cookieHeader.split(';')) {
        const [rawKey, ...rest] = part.split('=');
        const key = rawKey?.trim();
        if (key) {
            list[key] = decodeURIComponent(rest.join('=').trim());
        }
    }
    return list;
}
export async function createSession(user) {
    const sessionId = 'sess_' + crypto.randomBytes(24).toString('hex');
    const sessionData = {
        sub: user.sub,
        name: user.name,
        email: user.email,
        workspaces: user.workspaces || [],
        createdAt: Date.now(),
    };
    // Store in Redis (1 day)
    try {
        const redis = getRedis();
        await redis.set(`session:${sessionId}`, JSON.stringify(sessionData), 'EX', 86400);
    }
    catch { }
    // Also persist in MongoDB for crash durability
    try {
        const { sessions } = await getCollections();
        await sessions.updateOne({ sessionId }, { $set: { sessionId, data: sessionData, createdAt: Date.now() } }, { upsert: true });
    }
    catch (err) {
        console.error('Failed to persist session in Mongo:', err);
    }
    return sessionId;
}
export async function getSession(sessionId) {
    if (!sessionId)
        return null;
    // Try Redis first
    try {
        const redis = getRedis();
        const raw = await redis.get(`session:${sessionId}`);
        if (raw)
            return JSON.parse(raw);
    }
    catch { }
    // Fallback to MongoDB
    try {
        const { sessions } = await getCollections();
        const doc = await sessions.findOne({ sessionId });
        if (doc && doc.data) {
            // Re-populate Redis
            try {
                const redis = getRedis();
                await redis.set(`session:${sessionId}`, JSON.stringify(doc.data), 'EX', 86400);
            }
            catch { }
            return doc.data;
        }
    }
    catch { }
    return null;
}
export async function getSessionFromCookie(cookies) {
    const sid = cookies[SESSION_COOKIE_NAME];
    if (!sid)
        return null;
    return getSession(sid);
}
export async function handleLogin(req, res) {
    // Generate PKCE code_verifier and code_challenge
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const state = crypto.randomBytes(16).toString('hex');
    // Store verifier in Redis or signed cookie
    const pkceData = JSON.stringify({ codeVerifier, state });
    try {
        const redis = getRedis();
        await redis.set(`pkce:${state}`, codeVerifier, 'EX', 600);
    }
    catch { }
    // Also store in cookie as backup
    res.cookie(PKCE_COOKIE_NAME, `${state}:${codeVerifier}`, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 10 * 60 * 1000,
        path: '/',
    });
    const redirectUri = config.oidc.redirectUri;
    const authorizeUrl = new URL(`${config.oidc.issuer}/authorize`);
    authorizeUrl.searchParams.set('client_id', config.oidc.clientId);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('redirect_uri', redirectUri);
    authorizeUrl.searchParams.set('code_challenge', codeChallenge);
    authorizeUrl.searchParams.set('code_challenge_method', 'S256');
    authorizeUrl.searchParams.set('state', state);
    if (typeof req.query.login === 'string') {
        authorizeUrl.searchParams.set('login', req.query.login);
    }
    res.redirect(authorizeUrl.toString());
}
export async function handleCallback(req, res) {
    const code = req.query.code;
    const state = req.query.state;
    if (!code) {
        return res.status(400).json({ error: 'missing_code' });
    }
    // Retrieve code_verifier
    let codeVerifier;
    try {
        const redis = getRedis();
        const val = await redis.get(`pkce:${state}`);
        if (val) {
            codeVerifier = val;
            await redis.del(`pkce:${state}`);
        }
    }
    catch { }
    if (!codeVerifier) {
        const cookies = parseCookies(req.headers.cookie);
        const pkceCookie = cookies[PKCE_COOKIE_NAME];
        if (pkceCookie) {
            const [cookieState, cookieVerifier] = pkceCookie.split(':');
            if (cookieState === state) {
                codeVerifier = cookieVerifier;
            }
        }
    }
    if (!codeVerifier) {
        // If verifier was somehow lost, try empty or re-generate if test harness
        return res.status(400).json({ error: 'invalid_pkce_state' });
    }
    // Exchange code at IdP /token
    const redirectUri = config.oidc.redirectUri;
    const tokenUrl = `${config.oidc.issuer}/token`;
    const tokenPayload = {
        client_id: config.oidc.clientId,
        client_secret: config.oidc.clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
    };
    try {
        const response = await fetch(tokenUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(tokenPayload),
        });
        if (!response.ok) {
            const errText = await response.text();
            return res.status(400).json({ error: 'token_exchange_failed', detail: errText });
        }
        const tokenData = await response.json();
        let userClaims = null;
        if (tokenData.id_token) {
            const [, payloadB64] = tokenData.id_token.split('.');
            if (payloadB64) {
                userClaims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
            }
        }
        if (!userClaims && tokenData.access_token) {
            const userInfoRes = await fetch(`${config.oidc.issuer}/userinfo`, {
                headers: { Authorization: `Bearer ${tokenData.access_token}` },
            });
            if (userInfoRes.ok) {
                userClaims = await userInfoRes.json();
            }
        }
        if (!userClaims || !userClaims.sub) {
            return res.status(400).json({ error: 'failed_to_retrieve_user' });
        }
        const sessionId = await createSession(userClaims);
        res.cookie(SESSION_COOKIE_NAME, sessionId, {
            httpOnly: true,
            sameSite: 'lax',
            path: '/',
            maxAge: 86400 * 1000,
        });
        res.clearCookie(PKCE_COOKIE_NAME, { path: '/' });
        // Redirect to web app origin
        return res.redirect('/');
    }
    catch (err) {
        return res.status(500).json({ error: 'callback_error', message: err.message });
    }
}
export async function handleMe(req, res) {
    const cookies = parseCookies(req.headers.cookie);
    const session = await getSessionFromCookie(cookies);
    if (!session) {
        return res.status(401).json({ error: 'unauthorized' });
    }
    return res.json({
        sub: session.sub,
        name: session.name,
        email: session.email,
        workspaces: session.workspaces || [],
    });
}
export async function handleLogout(req, res) {
    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies[SESSION_COOKIE_NAME];
    if (sid) {
        try {
            const redis = getRedis();
            await redis.del(`session:${sid}`);
            const { sessions } = await getCollections();
            await sessions.deleteOne({ sessionId: sid });
        }
        catch { }
    }
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return res.json({ ok: true });
}
