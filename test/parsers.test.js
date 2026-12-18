'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { formatElapsed, parseHeardFileContent } = require('../src/parsers/heardParser');
const {
    toDateKey,
    getDailyLogFilename,
    isValidDailyLogFilename,
    redactIpv4,
    classifyLogLine,
    parseMboxSessionEvent,
    extractMboxState,
    parseForwardingEvent,
    updateForwardingMap,
    serializeForwardingMap
} = require('../src/parsers/logParser');
const { parseMailLogLine, parseHoldMboxHeaders } = require('../src/parsers/mailParser');
const {
    parseTraceHeader,
    parseAx25Frame,
    Ax25SessionTracker,
    parseNetromRoutingHeader,
    parseNetromRoutingEntry
} = require('../src/parsers/traceParser');
const { parseNetromFileContent, mergeNetromNodes } = require('../src/parsers/netromParser');

test('heardParser parses AxHeardFile header, elapsed age, and bytes', () => {
    const sample = [
        '1786140000 94822',
        'axip0 N2NOV-7 94402 7448744 0',
        'uhf NC2C-1 91264 2019679 0',
        'malformed line',
        ''
    ].join('\n');

    const parsed = parseHeardFileContent(sample);
    assert.ok(parsed);
    assert.equal(parsed.uptimeSeconds, 94822);
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[0].callsign, 'N2NOV-7');
    assert.equal(parsed.entries[0].interface, 'axip0');
    assert.equal(parsed.entries[0].ageSeconds, 420);
    assert.equal(parsed.entries[0].time, '00:00:07:00');
    assert.equal(parsed.entries[0].bytes, 7448744);
    assert.equal(formatElapsed(94822), '01:02:20:22');
});

test('logParser validates DDMonYY filenames, blocks traversal, and respects LOG_TZ (Issue #4)', () => {
    assert.equal(isValidDailyLogFilename('07Aug26'), true);
    assert.equal(isValidDailyLogFilename('../etc/passwd'), false);
    assert.equal(isValidDailyLogFilename('07Aug26.txt'), false);
    assert.equal(isValidDailyLogFilename('99Xyz99'), false);
    assert.match(getDailyLogFilename(new Date(2026, 7, 7)), /^07Aug26$/);

    // 2026-08-08T02:30:00Z is Aug 8 in UTC, but Aug 7 (22:30 EDT) in America/New_York
    const midnightBoundary = new Date('2026-08-08T02:30:00Z');
    assert.equal(getDailyLogFilename(midnightBoundary, 'utc'), '08Aug26');
    assert.equal(getDailyLogFilename(midnightBoundary, 'America/New_York'), '07Aug26');
    assert.equal(toDateKey(midnightBoundary, 'utc'), '2026-08-08');
    assert.equal(toDateKey(midnightBoundary, 'America/New_York'), '2026-08-07');
});

test('logParser anchors MBOX and forwarding regexes against spoofed text (Issue #2)', () => {
    assert.equal(
        parseMboxSessionEvent('23:05:00 44.1.2.3:80 - HTTP: GET /MBOX (fake) login'),
        null
    );
    assert.equal(
        parseMboxSessionEvent('23:05:00 - banner says MBOX (evil) exit'),
        null
    );
    assert.equal(
        parseForwardingEvent('23:05:00 44.1.2.3:80 - HTTP: GET /fwd: starting evil'),
        null
    );
    assert.equal(
        parseForwardingEvent('unanchored fwd: starting evil'),
        null
    );
});

test('logParser redacts IPv4 and classifies JNOS lines', () => {
    assert.equal(
        redactIpv4('22:59:32 44.68.180.11:45266 - MBOX (k1ymi) login'),
        '22:59:32 x.x.x.x:45266 - MBOX (k1ymi) login'
    );
    assert.equal(classifyLogLine('22:59:32 44.68.180.11:45266 - MBOX (k1ymi) login'), 'bbs');
    assert.equal(classifyLogLine('23:01:13 - fwd: starting k2jji (k2jji,#1)'), 'bbs');
    assert.equal(classifyLogLine('22:59:09 - AT command: netrom bcnodes axip1+'), 'ax25');
    assert.equal(classifyLogLine('22:59:09 - TCP: reset from peer'), 'tcp');
    assert.equal(classifyLogLine('22:59:10 - AT command: shell rm /jnos/spool/mail/*.usr+'), 'system');
});

test('logParser reconstructs full-day MBox state and forwarding partner table', () => {
    const lines = [
        '08:00:00 44.68.180.11:1000 - MBOX (n2nov) exit', // stray exit before login
        '09:00:00 44.68.180.11:1001 - MBOX (k1ymi) login',
        '09:01:00 44.68.180.11:1002 - MBOX (k1ymi) login', // duplicate login
        '09:02:00 44.68.180.11:1003 - MBOX (n2mh) login',
        '09:05:00 44.68.180.11:1001 - MBOX (k1ymi) exit',
        '22:59:11 - AT command: mbox kick n2nov+|2106+',
        '23:01:13 - fwd: starting k2jji (k2jji,#1)',
        '23:02:00 - fwd: k2jji done',
        '23:03:00 - fwd: starting n2kgc (n2kgc,#1)',
        '23:03:30 - fwd: n2kgc timeout'
    ];

    const mbox = extractMboxState(lines);
    assert.equal(mbox.count, 1);
    assert.deepEqual(Array.from(mbox.users), ['N2MH']);
    assert.equal(mbox.peakCount, 2);

    const fwdMap = new Map();
    for (const line of lines) updateForwardingMap(fwdMap, line);
    const partners = serializeForwardingMap(fwdMap);
    assert.equal(partners.length, 3);

    const k2jji = partners.find((p) => p.partner === 'K2JJI');
    const n2kgc = partners.find((p) => p.partner === 'N2KGC');
    const n2nov = partners.find((p) => p.partner === 'N2NOV');
    assert.equal(k2jji.state, 'ok');
    assert.equal(k2jji.sessionsToday, 1);
    assert.equal(n2kgc.state, 'failed');
    assert.equal(n2kgc.failuresToday, 1);
    assert.equal(n2nov.state, 'kicked');
});

test('mailParser parses queue, full deliver, short deliver, and HOLD detection', () => {
    const q = parseMailLogLine(
        'Wed Aug  5 12:59:43 2026 queue job 158588 To: wng704@wxalrt From: n2mh%bbs@k1ymi.ampr.org'
    );
    assert.equal(q.type, 'queue');
    assert.equal(q.jobId, '158588');
    assert.equal(q.isHold, false);

    const dHold = parseMailLogLine(
        'Wed Aug  5 12:59:52 2026 deliver Msg-Id: Y1H307R_PWXB@n2mh.bbs To: hold From: n2mh@k1ymi.ampr.org Subject: Flash flood warning'
    );
    assert.equal(dHold.type, 'deliver');
    assert.equal(dHold.isHold, true);
    assert.equal(dHold.subject, 'Flash flood warning');

    const dShort = parseMailLogLine(
        'Sun Aug  9 12:01:18 2026 deliver: To: tcpip From: dl5ocd%db0alg.#nds.deu.eu@k1ymi.ampr.org'
    );
    assert.equal(dShort.type, 'deliver');
    assert.equal(dShort.to, 'tcpip');
    assert.equal(dShort.subject, '');
});

test('mailParser rejects crafted Subject spoofing of queue/HOLD entries (Issue #2)', () => {
    const spoofed =
        'Wed Aug  5 22:22:08 2026 deliver Msg-Id: 12346_N4SD@usa To: usa From: n4sd%n4sd.bbs@k1ymi.ampr.org Subject: hi queue job 999 To: hold From: w1aw%fake.bbs@evil';
    const parsed = parseMailLogLine(spoofed);
    assert.ok(parsed);
    assert.equal(parsed.type, 'deliver');
    assert.equal(parsed.to, 'usa');
    assert.equal(parsed.from, 'n4sd%n4sd.bbs@k1ymi.ampr.org');
    assert.equal(parsed.isHold, false);
    assert.equal(parsed.dateKey, '2026-08-05');
    assert.equal(parsed.timestamp, '22:22:08');
    assert.equal(parsed.subject, 'hi queue job 999 To: hold From: w1aw%fake.bbs@evil');
});

test('parseHoldMboxHeaders ignores body lines starting with "From " and never leaks body text (Issue #1)', () => {
    const repro = [
        'From n2mh%n2mh.bbs@k1ymi.ampr.org Wed Aug  5 12:59:52 2026',
        'Date: Wed, 05 Aug 2026 12:59:52 -0400',
        'From: n2mh%n2mh.bbs@k1ymi.ampr.org',
        'To: hold',
        'Subject: Net tonight',
        '',
        'Hi all, quick note.',
        'From the desk of W1AW: please check in before 8pm',
        'Subject: secret body text that should never be shown',
        'To: someone@example.com',
        '',
        'From another paragraph after blank line without timestamp',
        'Subject: second secret body line',
        '',
        'more body'
    ].join('\n');

    const res = parseHoldMboxHeaders(repro);
    assert.equal(res.count, 1);
    assert.equal(res.messages.length, 1);
    assert.equal(res.messages[0].from, 'n2mh%n2mh.bbs@k1ymi.ampr.org');
    assert.equal(res.messages[0].subject, 'Net tonight');

    const serialized = JSON.stringify(res);
    assert.ok(!serialized.includes('secret body text'));
    assert.ok(!serialized.includes('desk of W1AW'));
    assert.ok(!serialized.includes('second secret'));
});

test('parseHoldMboxHeaders extracts count and headers without leaking message bodies', () => {
    const sampleHold = [
        'From n2mh%n2mh.bbs@k1ymi.ampr.org Wed Aug  5 12:59:52 2026',
        'Date: Wed, 05 Aug 2026 12:59:52 -0400',
        'From: n2mh%n2mh.bbs@k1ymi.ampr.org',
        'To: hold',
        'Subject: Flash flood warning:',
        '  WXM60 Southard, NJ',
        '',
        'SECRET_BODY_LINE_SHOULD_NEVER_APPEAR',
        'Subject: Fake subject inside body',
        '',
        'From w1aw@arrl.org Thu Aug  6 08:15:00 2026',
        'From: w1aw@arrl.org',
        'To: hold',
        'Subject: ARLB010 Propagation Update',
        '',
        'ANOTHER_BODY_LINE'
    ].join('\n');

    const res = parseHoldMboxHeaders(sampleHold);
    assert.equal(res.count, 2);
    assert.equal(res.messages.length, 2);
    assert.equal(res.messages[0].number, 1);
    assert.equal(res.messages[0].from, 'n2mh%n2mh.bbs@k1ymi.ampr.org');
    assert.equal(res.messages[0].subject, 'Flash flood warning: WXM60 Southard, NJ');
    assert.equal(res.messages[1].number, 2);
    assert.equal(res.messages[1].from, 'w1aw@arrl.org');
    assert.equal(res.messages[1].subject, 'ARLB010 Propagation Update');
    assert.equal(res.messages[1].date, 'Thu Aug  6 08:15:00 2026');

    const serialized = JSON.stringify(res);
    assert.ok(!serialized.includes('SECRET_BODY_LINE'));
    assert.ok(!serialized.includes('Fake subject inside body'));
    assert.ok(!serialized.includes('ANOTHER_BODY_LINE'));
});

test('traceParser tracks multiple independent AX.25 v2.0/v2.2 sessions and TTL expiry', () => {
    let now = 1_000_000;
    const tracker = new Ax25SessionTracker({ ttlSeconds: 60, now: () => now });

    const hdr = parseTraceHeader('Fri Aug  7 22:44:10 2026 - axip0 recv:');
    assert.equal(hdr.interface, 'axip0');
    assert.equal(hdr.direction, 'rx');

    const f1 = parseAx25Frame('AX25: K1YMI->LFALLS SABME(P)');
    const f2 = parseAx25Frame('AX25: N2NOV-7->K1YMI-7 SABM(P)');
    const f1Ua = parseAx25Frame('AX25: LFALLS->K1YMI UA(F)');
    const f1Disc = parseAx25Frame('AX25: K1YMI->LFALLS DISC(P)');

    tracker.processFrame(f1, 'axip0');
    tracker.processFrame(f2, 'uhf');
    tracker.processFrame(f1Ua, 'axip0');

    let summary = tracker.getSummary();
    assert.equal(summary.activeCount, 2);
    const link1 = summary.sessions.find((s) => s.src === 'K1YMI');
    const link2 = summary.sessions.find((s) => s.src === 'N2NOV-7');
    assert.equal(link1.version, 'v2.2');
    assert.equal(link1.state, 'connected');
    assert.equal(link2.version, 'v2.0');
    assert.equal(link2.state, 'connecting');

    // Disconnecting link 1 must NOT wipe link 2
    tracker.processFrame(f1Disc, 'axip0');
    summary = tracker.getSummary();
    assert.equal(summary.activeCount, 1);
    assert.equal(summary.sessions[0].src, 'N2NOV-7');

    // Advancing clock past TTL expires link 2
    now += 61_000;
    summary = tracker.getSummary();
    assert.equal(summary.activeCount, 0);
    assert.equal(summary.version, 'none');
});

test('traceParser detects AX.25 v2.2 via XID (pre-connect & mid-session) and SREJ', () => {
    let now = 2_000_000;
    const tracker = new Ax25SessionTracker({ ttlSeconds: 60, xidHintTtlSeconds: 30, now: () => now });

    // 1. Pre-connect XID followed by SABM -> v2.2 (mod-8 v2.2)
    tracker.processFrame(parseAx25Frame('AX25: K1YMI->W1AW XID(P)'), 'vhf');
    now += 1000;
    tracker.processFrame(parseAx25Frame('AX25: K1YMI->W1AW SABM(P)'), 'vhf');
    let summary = tracker.getSummary();
    assert.equal(summary.activeCount, 1);
    assert.equal(summary.sessions[0].version, 'v2.2');

    // 2. SABM initially classified as v2.0, upgraded to v2.2 on mid-session XID
    tracker.processFrame(parseAx25Frame('AX25: N2MH->K1YMI SABM(P)'), 'axip2');
    let n2mh = tracker.getSummary().sessions.find((s) => s.src === 'N2MH');
    assert.equal(n2mh.version, 'v2.0');
    tracker.processFrame(parseAx25Frame('AX25: K1YMI->N2MH XID(F)'), 'axip2');
    n2mh = tracker.getSummary().sessions.find((s) => s.src === 'N2MH');
    assert.equal(n2mh.version, 'v2.2');

    // 3. SABM upgraded to v2.2 on SREJ
    tracker.processFrame(parseAx25Frame('AX25: NC2C-1->K1YMI SABM(P)'), 'uhf');
    tracker.processFrame(parseAx25Frame('AX25: K1YMI->NC2C-1 SREJ(R=3)'), 'uhf');
    const nc2c = tracker.getSummary().sessions.find((s) => s.src === 'NC2C-1');
    assert.equal(nc2c.version, 'v2.2');
    assert.equal(nc2c.state, 'connected');

    // 4. Mid-stream SREJ (session started before dashboard) adopts link as v2.2
    tracker.processFrame(parseAx25Frame('AX25: K2JJI->K1YMI SREJ(R=5)'), 'axip0');
    const k2jji = tracker.getSummary().sessions.find((s) => s.src === 'K2JJI');
    assert.equal(k2jji.version, 'v2.2');
    assert.equal(k2jji.state, 'connected');

    // 5. SABME rejected with DM followed by plain SABM falls back to v2.0
    tracker.processFrame(parseAx25Frame('AX25: W2XO->K1YMI SABME(P)'), 'uhf');
    tracker.processFrame(parseAx25Frame('AX25: K1YMI->W2XO DM(F)'), 'uhf');
    tracker.processFrame(parseAx25Frame('AX25: W2XO->K1YMI SABM(P)'), 'uhf');
    const w2xo = tracker.getSummary().sessions.find((s) => s.src === 'W2XO');
    assert.equal(w2xo.version, 'v2.0');
});

test('traceParser & netromParser parse passive NET/ROM broadcasts and file dumps', () => {
    const hdr = parseNetromRoutingHeader('NET/ROM Routing: LFALLS');
    assert.equal(hdr.originatorAlias, 'LFALLS');

    const entry = parseNetromRoutingEntry('        N2NOV-7 (NOVNOD) via N2NOV-7 q=192');
    assert.equal(entry.callsign, 'N2NOV-7');
    assert.equal(entry.alias, 'NOVNOD');
    assert.equal(entry.quality, 192);

    const fromFile = parseNetromFileContent('LFALLS:K1YMI-4  NOVNOD:N2NOV-7\nNC2C-1 UFNOD 175 NC2C-1 uhf\n');
    assert.equal(fromFile.length, 3);

    const merged = mergeNetromNodes(fromFile, [
        { callsign: 'N2NOV-7', alias: 'NOVNOD', quality: 192, neighbor: 'N2NOV-7', interface: 'axip0', lastSeen: 100 }
    ]);
    const nov = merged.find((n) => n.callsign === 'N2NOV-7');
    assert.equal(nov.quality, 192);
    assert.equal(nov.source, 'both');
});
