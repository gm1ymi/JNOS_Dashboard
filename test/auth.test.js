'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { hashPassword, verifyPassword } = require('../src/auth');
const { createDashboardApp } = require('../server');

test('hashPassword and verifyPassword use salted scrypt and reject wrong/corrupt hashes', () => {
    const hash1 = hashPassword('super-secret-73');
    const hash2 = hashPassword('super-secret-73');
    assert.ok(hash1.startsWith('scrypt$'));
    assert.notEqual(hash1, hash2); // unique random salt per hash

    assert.equal(verifyPassword('super-secret-73', { passwordHash: hash1 }), true);
    assert.equal(verifyPassword('wrong-password', { passwordHash: hash1 }), false);
    assert.equal(verifyPassword('', { passwordHash: hash1 }), false);
    assert.equal(verifyPassword('super-secret-73', { passwordHash: 'scrypt$bad$short' }), false);
});

test('Auth fails closed (503) when AUTH_ENABLED=true without credentials', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jnos-auth-misconf-'));
    const dashboard = createDashboardApp({
        logDir: path.join(tmpRoot, 'logs'),
        heardFilePath: path.join(tmpRoot, 'AxHeardFile'),
        mailLogPath: path.join(tmpRoot, 'mail.log'),
        traceLogPath: path.join(tmpRoot, 'trace.log'),
        mqueueDir: path.join(tmpRoot, 'mqueue'),
        mailSpoolDir: path.join(tmpRoot, 'mail'),
        authEnabled: true,
        authUsername: '',
        authPasswordHash: '',
        authPassword: ''
    });

    await new Promise((resolve) => dashboard.server.listen(0, '127.0.0.1', resolve));
    const { port } = dashboard.server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        const homeRes = await fetch(`${baseUrl}/`, { redirect: 'manual' });
        assert.equal(homeRes.status, 503);

        const healthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthRes.status, 503);
    } finally {
        dashboard.closeAll();
        dashboard.io.close();
        await new Promise((resolve) => dashboard.server.close(resolve));
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('Full login flow protects HTML, /api/* (including /api/health), JS, and Socket.IO, with lockout and logout revocation', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jnos-auth-flow-'));
    const logDir = path.join(tmpRoot, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(
        path.join(tmpRoot, 'AxHeardFile'),
        `${Math.floor(Date.now() / 1000)} 1234\naxip0 N2NOV-7 1200 500 0\n`,
        'utf8'
    );

    const passwordHash = hashPassword('k1ymi-secret');
    const dashboard = createDashboardApp({
        logDir,
        heardFilePath: path.join(tmpRoot, 'AxHeardFile'),
        mailLogPath: path.join(tmpRoot, 'mail.log'),
        traceLogPath: path.join(tmpRoot, 'trace.log'),
        mqueueDir: path.join(tmpRoot, 'mqueue'),
        mailSpoolDir: path.join(tmpRoot, 'mail'),
        authEnabled: true,
        authUsername: 'k1ymi',
        authPasswordHash: passwordHash,
        authMaxFailedAttempts: 3
    });

    await new Promise((resolve) => dashboard.server.listen(0, '127.0.0.1', resolve));
    const { port } = dashboard.server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        // 1. Unauthenticated requests are blocked everywhere except /login & login assets
        const homeAnon = await fetch(`${baseUrl}/`, {
            headers: { Accept: 'text/html' },
            redirect: 'manual'
        });
        assert.equal(homeAnon.status, 302);
        assert.equal(homeAnon.headers.get('location'), '/login');

        const loginPage = await fetch(`${baseUrl}/login`);
        assert.equal(loginPage.status, 200);
        assert.ok((await loginPage.text()).includes('Authorized Access Required'));

        const cssRes = await fetch(`${baseUrl}/css/style.css`);
        assert.equal(cssRes.status, 200);

        const appJsAnon = await fetch(`${baseUrl}/js/app.js`);
        assert.equal(appJsAnon.status, 401);

        const healthAnon = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthAnon.status, 401);

        const statsAnon = await fetch(`${baseUrl}/api/stats`);
        assert.equal(statsAnon.status, 401);

        const logsAnon = await fetch(`${baseUrl}/api/logs`);
        assert.equal(logsAnon.status, 401);

        // Unauthenticated Socket.IO Engine.IO handshake must be rejected
        const wsAnon = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`);
        assert.notEqual(wsAnon.status, 200);

        // 2. Wrong credentials fail with 401; 3rd failure triggers lockout (429 on 4th)
        for (let i = 0; i < 3; i++) {
            const badRes = await fetch(`${baseUrl}/login`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    Accept: 'application/json'
                },
                body: new URLSearchParams({ username: 'k1ymi', password: 'wrong' }).toString()
            });
            assert.equal(badRes.status, 401);
        }

        const lockedRes = await fetch(`${baseUrl}/login`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                Accept: 'application/json'
            },
            body: new URLSearchParams({ username: 'k1ymi', password: 'k1ymi-secret' }).toString()
        });
        assert.equal(lockedRes.status, 429);

        // Clear lockout for test IP to verify successful login + session lifecycle
        dashboard.auth.clearFailedLogins('127.0.0.1');
        dashboard.auth.clearFailedLogins('::ffff:127.0.0.1');

        // 3. Valid login sets HttpOnly SameSite=Lax cookie
        const okLogin = await fetch(`${baseUrl}/login`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                Accept: 'application/json'
            },
            body: new URLSearchParams({ username: 'k1ymi', password: 'k1ymi-secret' }).toString()
        });
        assert.equal(okLogin.status, 200);
        const setCookie = okLogin.headers.get('set-cookie');
        assert.ok(setCookie && setCookie.includes('jnos_session='));
        assert.ok(setCookie.includes('HttpOnly'));
        assert.ok(setCookie.includes('SameSite=Lax'));

        const cookieHeader = setCookie.split(';')[0];

        // 4. Authenticated requests succeed for HTML, JS, /api/health, /api/stats, and Socket.IO
        const homeAuthed = await fetch(`${baseUrl}/`, { headers: { Cookie: cookieHeader } });
        assert.equal(homeAuthed.status, 200);

        const healthAuthed = await fetch(`${baseUrl}/api/health`, { headers: { Cookie: cookieHeader } });
        assert.equal(healthAuthed.status, 200);
        assert.equal((await healthAuthed.json()).status, 'ok');

        const wsAuthed = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`, {
            headers: { Cookie: cookieHeader }
        });
        assert.equal(wsAuthed.status, 200);

        // 5. Logout immediately revokes the session cookie
        const logoutRes = await fetch(`${baseUrl}/logout`, {
            method: 'POST',
            headers: { Cookie: cookieHeader, Accept: 'application/json' }
        });
        assert.equal(logoutRes.status, 200);

        const healthAfterLogout = await fetch(`${baseUrl}/api/health`, {
            headers: { Cookie: cookieHeader }
        });
        assert.equal(healthAfterLogout.status, 401);

        const wsAfterLogout = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`, {
            headers: { Cookie: cookieHeader }
        });
        assert.notEqual(wsAfterLogout.status, 200);
    } finally {
        dashboard.closeAll();
        dashboard.io.close();
        await new Promise((resolve) => dashboard.server.close(resolve));
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});
