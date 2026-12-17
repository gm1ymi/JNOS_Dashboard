'use strict';

/**
 * Local synthetic JNOS 2.0 simulator for testing the dashboard without a live JNOS box.
 * Creates realistic temporary JNOS files in /tmp/jnos-sim-<pid>, starts the dashboard,
 * and appends simulated AX.25, MBOX, forwarding, mail, and AxHeardFile events every few seconds.
 *
 * Usage: npm run sim
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDashboardApp } = require('../server');
const { getDailyLogFilename } = require('../src/parsers/logParser');

const simRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jnos-sim-'));
const logDir = path.join(simRoot, 'logs');
const spoolDir = path.join(simRoot, 'spool');
const mqueueDir = path.join(spoolDir, 'mqueue');
const mailSpoolDir = path.join(spoolDir, 'mail');

fs.mkdirSync(logDir, { recursive: true });
fs.mkdirSync(mqueueDir, { recursive: true });
fs.mkdirSync(mailSpoolDir, { recursive: true });

const dailyLogPath = path.join(logDir, getDailyLogFilename());
const heardFilePath = path.join(simRoot, 'AxHeardFile');
const mailLogPath = path.join(spoolDir, 'mail.log');
const traceLogPath = path.join(simRoot, 'trace.log');
const netromFilePath = path.join(simRoot, 'nrnodes.txt');

let uptime = 94822;
let n2novBytes = 7448744;
let nc2cBytes = 2019679;

function writeHeard() {
    const epoch = Math.floor(Date.now() / 1000);
    const content = [
        `${epoch} ${uptime}`,
        `axip0 N2NOV-7 ${uptime - 120} ${n2novBytes} 0`,
        `axip2 N2MH-8 ${uptime - 637} 892247 0`,
        `uhf NC2C-1 ${uptime - 3558} ${nc2cBytes} 0`,
        `uhf NC2C-2 ${uptime - 14656} 1274 0`,
        `vhf K1YMI-10 ${uptime - 19550} 286 0`,
        `vhf N2MNT-2 ${uptime - 61085} 143 0`
    ].join('\n') + '\n';
    fs.writeFileSync(heardFilePath, content, 'utf8');
}

fs.writeFileSync(
    dailyLogPath,
    [
        '22:56:19 - AT command: mbox kick q2ny+|2102+',
        '22:59:09 - AT command: netrom bcnodes axip1+|2105+',
        '22:59:11 - AT command: mbox kick n2nov+|2106+',
        '22:59:11 - AT command: ax25 heard save+|2094+',
        '22:59:32 44.68.180.11:45266 - MBOX (k1ymi) login',
        '23:01:13 - fwd: starting k2jji (k2jji,#1)'
    ].join('\n') + '\n',
    'utf8'
);

fs.writeFileSync(
    mailLogPath,
    [
        'Wed Aug  5 22:21:33 2026 queue job 158588 To: spacwx@usa From: n4sd%n4sd.bbs@k1ymi.ampr.org',
        'Wed Aug  5 22:21:39 2026 deliver Msg-Id: 12345_N4SD@usa To: usa From: n4sd%n4sd.bbs@k1ymi.ampr.org Subject: Space Weather 3-Day Forecast',
        'Wed Aug  5 22:22:08 2026 deliver Msg-Id: 12346_N4SD@usa To: hold From: n2mh%n2mh.bbs@k1ymi.ampr.org Subject: Flash flood warning: Southard, NJ'
    ].join('\n') + '\n',
    'utf8'
);

fs.writeFileSync(
    traceLogPath,
    [
        'Fri Aug  7 22:44:10 2026 - vhf sent:',
        'KISS: Port 0 Data',
        'AX25: K1YMI-4->MAIL UI pid=Text',
        '0000 Mail for: k2jji kb2rsk kec95 hold',
        'Fri Aug  7 22:45:01 2026 - axip0 recv:',
        'AX25: N2NOV-7->K1YMI-7 SABME(P)',
        'Fri Aug  7 22:45:02 2026 - axip0 sent:',
        'AX25: K1YMI-7->N2NOV-7 UA(F)',
        'Fri Aug  7 22:45:20 2026 - uhf recv:',
        'NET/ROM Routing: LFALLS',
        '        N2NOV-7 (NOVNOD) via N2NOV-7 q=192',
        '        N2MH-8 (MHNOD) via N2MH-8 q=180'
    ].join('\n') + '\n',
    'utf8'
);

fs.writeFileSync(
    netromFilePath,
    [
        'LFALLS:K1YMI-4  NOVNOD:N2NOV-7  MHNOD:N2MH-8',
        'NC2C-1 UFNOD 175 NC2C-1 uhf'
    ].join('\n') + '\n',
    'utf8'
);

fs.writeFileSync(path.join(mqueueDir, '158589.wrk'), 'simulated work file\n', 'utf8');
fs.writeFileSync(
    path.join(mailSpoolDir, 'hold.txt'),
    [
        'From n2mh%n2mh.bbs@k1ymi.ampr.org Wed Aug  5 12:59:52 2026',
        'Date: Wed, 05 Aug 2026 12:59:52 -0400',
        'From: n2mh%n2mh.bbs@k1ymi.ampr.org',
        'To: hold',
        'Subject: Flash flood warning: WXM60 Southard, NJ',
        '',
        'Simulated message body (never sent to browser).',
        '',
        'From dl5ocd%db0alg.#nds.deu.eu@k1ymi.ampr.org Sun Aug  9 12:01:18 2026',
        'Date: Sun, 09 Aug 2026 12:01:18 +0000',
        'From: dl5ocd%db0alg.#nds.deu.eu@k1ymi.ampr.org',
        'To: hold',
        'Subject: EU Packet Routing Bulletin',
        '',
        'Second simulated body (never sent to browser).'
    ].join('\n') + '\n',
    'utf8'
);
writeHeard();

const port = parseInt(process.env.PORT, 10) || 3000;
const host = process.env.HOST || '0.0.0.0';
const dashboard = createDashboardApp({
    port,
    host,
    stationCallsign: 'K1YMI-SIM',
    logDir,
    heardFilePath,
    mailLogPath,
    traceLogPath,
    mqueueDir,
    mailSpoolDir,
    netromFilePath
});

dashboard.server.listen(port, host, () => {
    console.log(`JNOS Dashboard SIMULATOR running at http://localhost:${port} (bound to ${host})`);
    console.log(`Simulated /jnos root: ${simRoot}`);
});

let tick = 0;
const timer = setInterval(() => {
    tick += 1;
    uptime += 5;
    n2novBytes += 256;
    nc2cBytes += 128;
    writeHeard();

    const ts = new Date().toLocaleTimeString('en-GB');
    if (tick % 2 === 1) {
        fs.appendFileSync(
            traceLogPath,
            `Fri Aug  7 ${ts} 2026 - axip0 recv:\nAX25: N2NOV-7->K1YMI-7 I(S=${tick % 8},R=0) pid=Text\n`
        );
    } else {
        fs.appendFileSync(
            dailyLogPath,
            `${ts} - fwd: k2jji complete\n`
        );
    }
}, 5000);

function cleanup() {
    clearInterval(timer);
    dashboard.closeAll();
    dashboard.io.close();
    dashboard.server.close(() => {
        fs.rmSync(simRoot, { recursive: true, force: true });
        process.exit(0);
    });
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
