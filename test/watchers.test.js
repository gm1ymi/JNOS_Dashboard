'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createDashboardApp } = require('../server');
const { getDailyLogFilename } = require('../src/parsers/logParser');
const { createNetromWatcher } = require('../src/watchers/netromWatcher');

test('Watchers seed full-day state and stream live events to connected clients', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jnos-watch-test-'));
    const logDir = path.join(tmpRoot, 'logs');
    const spoolDir = path.join(tmpRoot, 'spool');
    const mqueueDir = path.join(spoolDir, 'mqueue');
    const mailSpoolDir = path.join(spoolDir, 'mail');

    fs.mkdirSync(logDir, { recursive: true });
    fs.mkdirSync(mqueueDir, { recursive: true });
    fs.mkdirSync(mailSpoolDir, { recursive: true });

    const dailyLogPath = path.join(logDir, getDailyLogFilename());
    const heardFilePath = path.join(tmpRoot, 'AxHeardFile');
    const mailLogPath = path.join(spoolDir, 'mail.log');
    const traceLogPath = path.join(tmpRoot, 'trace.log');
    const netromFilePath = path.join(tmpRoot, 'nrnodes.txt');

    // Seed with >5 lines so we verify full-day MBox seeding (line 1 login survives past 5 lines!)
    fs.writeFileSync(
        dailyLogPath,
        [
            '08:00:00 44.68.180.11:1001 - MBOX (k1ymi) login',
            '08:01:00 - AT command: ax25 heard save+|100+',
            '08:02:00 - AT command: ax25 heard save+|101+',
            '08:03:00 - AT command: ax25 heard save+|102+',
            '08:04:00 - AT command: ax25 heard save+|103+',
            '08:05:00 - AT command: ax25 heard save+|104+',
            '08:06:00 - AT command: ax25 heard save+|105+',
            '08:07:00 - fwd: starting k2jji (k2jji,#1)'
        ].join('\n') + '\n',
        'utf8'
    );
    fs.writeFileSync(
        heardFilePath,
        `${Math.floor(Date.now() / 1000)} 9000\naxip0 N2NOV-7 8900 1000 0\n`,
        'utf8'
    );
    fs.writeFileSync(
        mailLogPath,
        'Wed Aug  5 12:59:52 2026 deliver Msg-Id: ABC@test To: hold From: n2mh@k1ymi.ampr.org Subject: Test Hold\n',
        'utf8'
    );
    fs.writeFileSync(
        traceLogPath,
        [
            'Fri Aug  7 22:45:01 2026 - axip0 recv:',
            'AX25: N2NOV-7->K1YMI-7 SABME(P)',
            'Fri Aug  7 22:45:02 2026 - axip0 sent:',
            'AX25: K1YMI-7->N2NOV-7 UA(F)'
        ].join('\n') + '\n',
        'utf8'
    );
    fs.writeFileSync(netromFilePath, 'LFALLS:K1YMI-4  NOVNOD:N2NOV-7\n', 'utf8');
    fs.writeFileSync(path.join(mqueueDir, '1001.wrk'), 'work\n', 'utf8');
    fs.writeFileSync(
        path.join(mailSpoolDir, 'hold.txt'),
        [
            'From n2mh@k1ymi.ampr.org Wed Aug  5 12:59:52 2026',
            'Date: Wed, 05 Aug 2026 12:59:52 -0400',
            'From: n2mh@k1ymi.ampr.org',
            'To: hold',
            'Subject: Test Hold Header',
            '',
            'PRIVATE_BODY_TEXT'
        ].join('\n') + '\n',
        'utf8'
    );

    const dashboard = createDashboardApp({
        logDir,
        heardFilePath,
        mailLogPath,
        traceLogPath,
        mqueueDir,
        mailSpoolDir,
        netromFilePath
    });

    // Wait briefly for initial async fs.readFile/readdir calls to complete
    await new Promise((r) => setTimeout(r, 200));

    // Simulate a Socket.IO client receiving initial backfill by attaching a mock emitter
    const received = {};
    const mockSocket = {
        emit(event, data) {
            received[event] = data;
        }
    };
    dashboard.io.emit('connection', mockSocket); // triggers nothing on server; invoke listener directly
    const connListeners = dashboard.io.listeners('connection');
    assert.ok(connListeners.length > 0);
    connListeners[0](mockSocket);

    try {
        assert.equal(received.mbox_users_update.count, 1);
        assert.deepEqual(received.mbox_users_update.users, ['K1YMI']);
        assert.equal(received.forwarding_update.length, 1);
        assert.equal(received.forwarding_update[0].partner, 'K2JJI');
        assert.equal(received.forwarding_update[0].state, 'active');
        assert.equal(received.ax25_status_update.activeCount, 1);
        assert.equal(received.ax25_status_update.version, 'v2.2');
        assert.equal(received.netrom_update.length, 2);
        assert.equal(received.spool_update.mqueueCount, 1);
        assert.equal(received.spool_update.holdHasMessages, true);
        assert.equal(received.spool_update.holdCount, 1);
        assert.equal(received.spool_update.holdMessages.length, 1);
        assert.equal(received.spool_update.holdMessages[0].from, 'n2mh@k1ymi.ampr.org');
        assert.equal(received.spool_update.holdMessages[0].subject, 'Test Hold Header');
        assert.ok(!JSON.stringify(received.spool_update).includes('PRIVATE_BODY_TEXT'));
        assert.equal(received.mheard_update.entries.length, 1);
        assert.equal(received.mail_history.length, 1);
        assert.equal(received.mail_history[0].isHold, true);
    } finally {
        dashboard.closeAll();
        dashboard.io.close();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('netromWatcher bounds passive node map and expires stale entries (Issue #3)', () => {
    let now = 1_000_000;
    const emitted = [];
    const mockIo = {
        emit(evt, payload) {
            emitted.push({ evt, payload });
        }
    };

    const watcher = createNetromWatcher({
        config: {
            netromFilePath: '',
            netromMaxPassiveNodes: 3,
            netromPassiveTtlSeconds: 60
        },
        io: mockIo,
        now: () => now
    });

    try {
        watcher.recordPassiveObservation({ callsign: 'N1AAA-7', alias: 'AAA', quality: 190, lastSeen: now });
        now += 1000;
        watcher.recordPassiveObservation({ callsign: 'N2BBB-7', alias: 'BBB', quality: 180, lastSeen: now });
        now += 1000;
        watcher.recordPassiveObservation({ callsign: 'N3CCC-7', alias: 'CCC', quality: 170, lastSeen: now });
        now += 1000;
        // 4th node must evict oldest (N1AAA-7)
        watcher.recordPassiveObservation({ callsign: 'N4DDD-7', alias: 'DDD', quality: 160, lastSeen: now });

        const state = watcher.getState();
        assert.equal(state.length, 3);
        assert.ok(!state.some((n) => n.callsign === 'N1AAA-7'));
        assert.ok(state.some((n) => n.callsign === 'N4DDD-7'));

        // Advance past TTL: all expired
        now += 65_000;
        assert.equal(watcher.getState().length, 0);
    } finally {
        watcher.close();
    }
});
