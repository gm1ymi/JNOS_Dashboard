'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createDashboardApp } = require('../server');
const { getDailyLogFilename } = require('../src/parsers/logParser');

test('Read-only REST API, security headers, IP redaction, and path traversal rejection', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jnos-api-test-'));
    const logDir = path.join(tmpRoot, 'logs');
    const spoolDir = path.join(tmpRoot, 'spool');
    const mqueueDir = path.join(spoolDir, 'mqueue');
    const mailSpoolDir = path.join(spoolDir, 'mail');

    fs.mkdirSync(logDir, { recursive: true });
    fs.mkdirSync(mqueueDir, { recursive: true });
    fs.mkdirSync(mailSpoolDir, { recursive: true });

    const todayFile = getDailyLogFilename();
    fs.writeFileSync(
        path.join(logDir, todayFile),
        [
            '22:59:32 44.68.180.11:45266 - MBOX (k1ymi) login',
            '23:01:13 - fwd: starting k2jji (k2jji,#1)',
            '23:02:00 - TCP: reset peer 44.1.2.3'
        ].join('\n') + '\n',
        'utf8'
    );
    fs.writeFileSync(path.join(logDir, 'not-a-jnos-log.txt'), 'secret\n', 'utf8');
    fs.writeFileSync(
        path.join(tmpRoot, 'AxHeardFile'),
        `${Math.floor(Date.now() / 1000)} 5000\naxip0 N2NOV-7 4900 12345 0\n`,
        'utf8'
    );
    fs.writeFileSync(path.join(spoolDir, 'mail.log'), '', 'utf8');
    fs.writeFileSync(path.join(tmpRoot, 'trace.log'), '', 'utf8');

    const dashboard = createDashboardApp({
        stationCallsign: 'K1YMI-TEST',
        logDir,
        heardFilePath: path.join(tmpRoot, 'AxHeardFile'),
        mailLogPath: path.join(spoolDir, 'mail.log'),
        traceLogPath: path.join(tmpRoot, 'trace.log'),
        mqueueDir,
        mailSpoolDir,
        redactIps: true
    });

    await new Promise((resolve) => dashboard.server.listen(0, '127.0.0.1', resolve));
    const { port } = dashboard.server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        // 1. Static index + security headers
        const homeRes = await fetch(`${baseUrl}/`);
        assert.equal(homeRes.status, 200);
        assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(homeRes.headers.get('x-frame-options'), 'SAMEORIGIN');
        assert.ok(homeRes.headers.get('content-security-policy').includes("script-src 'self'"));

        // 2. Strictly read-only: POST/DELETE rejected with 405
        const postRes = await fetch(`${baseUrl}/api/health`, { method: 'POST' });
        assert.equal(postRes.status, 405);
        const delRes = await fetch(`${baseUrl}/api/logs/${todayFile}`, { method: 'DELETE' });
        assert.equal(delRes.status, 405);

        // 3. Health & config endpoints
        const healthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthRes.status, 200);
        const health = await healthRes.json();
        assert.equal(health.status, 'ok');
        assert.equal(health.files.heardFile.exists, true);

        const cfgRes = await fetch(`${baseUrl}/api/config`);
        const cfg = await cfgRes.json();
        assert.equal(cfg.stationCallsign, 'K1YMI-TEST');
        assert.equal(cfg.readOnly, true);

        // 4. Daily logs list only exposes valid DDMonYY files
        const listRes = await fetch(`${baseUrl}/api/logs`);
        const listData = await listRes.json();
        assert.equal(listData.files.length, 1);
        assert.equal(listData.files[0].filename, todayFile);

        // 5. Log content respects category filter and REDACT_IPS=true
        const logRes = await fetch(`${baseUrl}/api/logs/${todayFile}?category=bbs`);
        assert.equal(logRes.status, 200);
        const logData = await logRes.json();
        assert.equal(logData.total, 2);
        assert.ok(logData.entries[0].text.includes('x.x.x.x:45266'));
        assert.ok(!logData.entries[0].text.includes('44.68.180.11'));

        // 6. Path traversal & invalid filenames rejected with 400
        const trav1 = await fetch(`${baseUrl}/api/logs/..%2F..%2Fetc%2Fpasswd`);
        assert.equal(trav1.status, 400);
        const trav2 = await fetch(`${baseUrl}/api/logs/not-a-jnos-log.txt`);
        assert.equal(trav2.status, 400);

        // 7. Stats endpoint works
        const statsRes = await fetch(`${baseUrl}/api/stats`);
        assert.equal(statsRes.status, 200);
        const stats = await statsRes.json();
        assert.equal(stats.bucketMinutes, 5);
    } finally {
        dashboard.closeAll();
        dashboard.io.close();
        await new Promise((resolve) => dashboard.server.close(resolve));
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});
