'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { StatsStore } = require('../src/statsStore');

test('StatsStore computes per-interface deltas, handles JNOS restarts, and persists JSON', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnos-stats-test-'));
    const statsFile = path.join(tmpDir, 'stats.json');
    let now = new Date('2026-08-07T12:00:00Z').getTime();

    const store = new StatsStore({ persistPath: statsFile, now: () => now });

    // Baseline sample (no fake delta spike)
    let res = store.recordHeardSnapshot({
        uptimeSeconds: 1000,
        entries: [
            { interface: 'axip0', callsign: 'N2NOV-7', bytes: 5000 },
            { interface: 'uhf', callsign: 'NC2C-1', bytes: 1000 }
        ]
    });
    assert.equal(res.restarted, false);
    assert.equal(store.getSnapshot().today.uniqueStationsCount, 2);

    // Second sample: +500 on axip0, +250 on uhf
    now += 60_000;
    res = store.recordHeardSnapshot({
        uptimeSeconds: 1060,
        entries: [
            { interface: 'axip0', callsign: 'N2NOV-7', bytes: 5500 },
            { interface: 'uhf', callsign: 'NC2C-1', bytes: 1250 }
        ]
    });
    assert.equal(res.restarted, false);
    assert.equal(res.ifaceDeltas.axip0, 500);
    assert.equal(res.ifaceDeltas.uhf, 250);

    // Simulated JNOS restart: uptime drops to 10, counters reset to small values
    now += 60_000;
    res = store.recordHeardSnapshot({
        uptimeSeconds: 10,
        entries: [
            { interface: 'axip0', callsign: 'N2NOV-7', bytes: 120 },
            { interface: 'uhf', callsign: 'NC2C-1', bytes: 80 }
        ]
    });
    assert.equal(res.restarted, true);
    assert.equal(res.ifaceDeltas.axip0, 120);
    assert.equal(res.ifaceDeltas.uhf, 80);

    store.recordMailEvent({ type: 'queue', isHold: false, dateKey: '2026-08-07' });
    store.recordMailEvent({ type: 'deliver', isHold: true, dateKey: '2026-08-07' });
    store.recordMboxLogin(2);
    store.recordAx25Connect('v2.2');
    store.recordAx25Connect('v2.0');

    store.flush();
    store.close();

    // Reload into fresh instance and verify persistence
    const reloaded = new StatsStore({ persistPath: statsFile, now: () => now });
    const snap = reloaded.getSnapshot();
    assert.equal(snap.today.mailQueued, 1);
    assert.equal(snap.today.mailDelivered, 1);
    assert.equal(snap.today.mailHeld, 1);
    assert.equal(snap.today.peakMboxUsers, 2);
    assert.equal(snap.today.ax25V22Connects, 1);
    assert.equal(snap.today.ax25V20Connects, 1);
    assert.equal(snap.today.interfaceBytes.axip0, 620);

    reloaded.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('StatsStore normalizes corrupt/legacy stats.json and clamps bogus mail dateKeys (Issue #6)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnos-stats-corrupt-'));
    const statsFile = path.join(tmpDir, 'stats.json');
    const now = new Date('2026-08-07T12:00:00Z').getTime();

    try {
        // Legacy/partial day missing uniqueStations and invalid numeric types
        fs.writeFileSync(
            statsFile,
            JSON.stringify({
                interfaceBuckets: { axip0: [{ ts: now, delta: 100 }, { bad: true }], badIface: 'nope' },
                daily: {
                    '2026-08-07': { mailDelivered: 5 },
                    'not-a-date': { mailDelivered: 99 }
                }
            }),
            'utf8'
        );

        const store = new StatsStore({ persistPath: statsFile, timeZone: 'utc', now: () => now });
        const snap = store.getSnapshot();
        assert.equal(snap.today.mailDelivered, 5);
        assert.equal(snap.today.uniqueStationsCount, 0);
        assert.equal(snap.daily.length, 1);

        // Out-of-range mail dateKeys must be clamped to today rather than creating bogus buckets
        store.recordMailEvent({ type: 'deliver', isHold: false, dateKey: '1999-01-01' });
        store.recordMailEvent({ type: 'queue', isHold: false, dateKey: '2099-12-31' });
        const after = store.getSnapshot();
        assert.equal(after.daily.length, 1);
        assert.equal(after.today.mailDelivered, 6);
        assert.equal(after.today.mailQueued, 1);
        store.close();

        // Completely malformed JSON falls back cleanly without throwing
        fs.writeFileSync(statsFile, '{not valid json', 'utf8');
        const store2 = new StatsStore({ persistPath: statsFile, timeZone: 'utc', now: () => now });
        assert.equal(store2.getSnapshot().today.mailDelivered, 0);
        store2.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
