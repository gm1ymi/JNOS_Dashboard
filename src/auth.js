'use strict';

const crypto = require('crypto');

const SESSION_COOKIE_NAME = 'jnos_session';
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };
const MAX_SESSIONS = 500;
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_FAILED_LOGINS = 5;
const MAX_LOCKOUT_KEYS = 2000;

/**
 * Generates a salted scrypt password hash suitable for AUTH_PASSWORD_HASH.
 * Format: scrypt$<saltHex>$<derivedKeyHex>
 */
function hashPassword(password) {
    if (typeof password !== 'string' || password.length === 0) {
        throw new Error('Password must be a non-empty string');
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS).toString('hex');
    return `scrypt$${salt}$${derived}`;
}

/**
 * Constant-time string comparison (normalizes length via SHA-256 first).
 */
function safeEqualString(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
    const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
    return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Verifies a plaintext candidate password against a scrypt hash (preferred)
 * or a plaintext fallback secret (constant-time).
 */
function verifyPassword(candidate, { passwordHash = '', plaintextPassword = '' } = {}) {
    if (typeof candidate !== 'string' || candidate.length === 0) return false;

    if (passwordHash) {
        const parts = String(passwordHash).split('$');
        if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) {
            return false;
        }
        try {
            const expectedBuf = Buffer.from(parts[2], 'hex');
            if (expectedBuf.length !== SCRYPT_KEYLEN) return false;
            const actualBuf = crypto.scryptSync(candidate, parts[1], SCRYPT_KEYLEN, SCRYPT_OPTIONS);
            return crypto.timingSafeEqual(actualBuf, expectedBuf);
        } catch {
            return false;
        }
    }

    if (plaintextPassword) {
        return safeEqualString(candidate, plaintextPassword);
    }

    return false;
}

/**
 * Parses the Cookie header into a key/value map without external dependencies.
 */
function parseCookies(cookieHeader) {
    const cookies = {};
    if (typeof cookieHeader !== 'string' || !cookieHeader) return cookies;
    for (const part of cookieHeader.split(';')) {
        const eqIdx = part.indexOf('=');
        if (eqIdx === -1) continue;
        const key = part.slice(0, eqIdx).trim();
        const val = part.slice(eqIdx + 1).trim();
        if (!key) continue;
        try {
            cookies[key] = decodeURIComponent(val);
        } catch {
            cookies[key] = val;
        }
    }
    return cookies;
}

function createAuthManager({ config, now = () => Date.now() }) {
    const username = String(config.authUsername || '').trim();
    const passwordHash = String(config.authPasswordHash || '').trim();
    const plaintextPassword = String(config.authPassword || '');
    const hasCredentials = Boolean(username && (passwordHash || plaintextPassword));

    // Auth is active if explicitly enabled OR if credentials are configured (auto mode)
    const enabled =
        config.authEnabled === true ||
        (config.authEnabled === 'auto' && hasCredentials);

    const misconfigured = enabled && !hasCredentials;
    const sessionTtlMs = Math.max(1, Number(config.authSessionHours) || 24) * 3600 * 1000;
    const maxFailedAttempts = Math.max(1, Number(config.authMaxFailedAttempts) || MAX_FAILED_LOGINS);

    // Map<sessionToken, { username, createdAt, expiresAt }>
    const sessions = new Map();
    // Map<ip, number[]> timestamps of failed login attempts
    const failedAttempts = new Map();

    function pruneExpiredSessions() {
        const current = now();
        for (const [token, session] of sessions.entries()) {
            if (session.expiresAt <= current) {
                sessions.delete(token);
            }
        }
    }

    function createSession(user) {
        pruneExpiredSessions();
        while (sessions.size >= MAX_SESSIONS) {
            const oldestToken = sessions.keys().next().value;
            if (oldestToken === undefined) break;
            sessions.delete(oldestToken);
        }

        const token = crypto.randomBytes(32).toString('base64url');
        const createdAt = now();
        sessions.set(token, {
            username: user,
            createdAt,
            expiresAt: createdAt + sessionTtlMs
        });
        return token;
    }

    function getSessionFromRequest(req) {
        const cookies = parseCookies(req.headers?.cookie);
        const token = cookies[SESSION_COOKIE_NAME];
        if (!token) return null;

        const session = sessions.get(token);
        if (!session) return null;

        if (session.expiresAt <= now()) {
            sessions.delete(token);
            return null;
        }
        return { token, ...session };
    }

    function revokeSession(token) {
        if (token) sessions.delete(token);
    }

    function isLockedOut(ip) {
        const attempts = failedAttempts.get(ip);
        if (!attempts) return false;
        const cutoff = now() - LOGIN_WINDOW_MS;
        while (attempts.length > 0 && attempts[0] <= cutoff) {
            attempts.shift();
        }
        if (attempts.length === 0) {
            failedAttempts.delete(ip);
            return false;
        }
        return attempts.length >= maxFailedAttempts;
    }

    function recordFailedLogin(ip) {
        const current = now();
        const cutoff = current - LOGIN_WINDOW_MS;
        let attempts = failedAttempts.get(ip);
        if (!attempts) {
            if (failedAttempts.size >= MAX_LOCKOUT_KEYS) {
                const oldestKey = failedAttempts.keys().next().value;
                if (oldestKey !== undefined) failedAttempts.delete(oldestKey);
            }
            attempts = [];
            failedAttempts.set(ip, attempts);
        }
        while (attempts.length > 0 && attempts[0] <= cutoff) {
            attempts.shift();
        }
        attempts.push(current);
    }

    function clearFailedLogins(ip) {
        failedAttempts.delete(ip);
    }

    function verifyCredentials(candidateUser, candidatePass) {
        if (!hasCredentials) return false;
        const userOk = safeEqualString(String(candidateUser || '').trim(), username);
        const passOk = verifyPassword(String(candidatePass || ''), {
            passwordHash,
            plaintextPassword
        });
        return userOk && passOk;
    }

    function shouldUseSecureCookie(req) {
        if (config.authCookieSecure === true) return true;
        if (config.authCookieSecure === false) return false;
        // 'auto': mark Secure automatically when served over HTTPS (direct or via trusted proxy)
        if (req.secure) return true;
        if (config.trustProxy !== false) {
            const proto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
            if (proto === 'https') return true;
        }
        return false;
    }

    function buildSessionCookie(token, req) {
        const maxAgeSec = Math.floor(sessionTtlMs / 1000);
        const parts = [
            `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
            'Path=/',
            'HttpOnly',
            'SameSite=Lax',
            `Max-Age=${maxAgeSec}`
        ];
        if (shouldUseSecureCookie(req)) parts.push('Secure');
        return parts.join('; ');
    }

    function buildClearCookie(req) {
        const parts = [
            `${SESSION_COOKIE_NAME}=`,
            'Path=/',
            'HttpOnly',
            'SameSite=Lax',
            'Max-Age=0'
        ];
        if (shouldUseSecureCookie(req)) parts.push('Secure');
        return parts.join('; ');
    }

    const cleanupTimer = setInterval(pruneExpiredSessions, 15 * 60 * 1000);
    cleanupTimer.unref();

    return {
        enabled,
        misconfigured,
        hasCredentials,
        verifyCredentials,
        createSession,
        getSessionFromRequest,
        revokeSession,
        isLockedOut,
        recordFailedLogin,
        clearFailedLogins,
        buildSessionCookie,
        buildClearCookie,
        isAuthenticatedRequest(req) {
            if (!enabled) return true;
            if (misconfigured) return false;
            return Boolean(getSessionFromRequest(req));
        },
        close() {
            clearInterval(cleanupTimer);
            sessions.clear();
            failedAttempts.clear();
        }
    };
}

module.exports = {
    SESSION_COOKIE_NAME,
    hashPassword,
    verifyPassword,
    parseCookies,
    createAuthManager
};
