'use strict';

const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const { loadConfig } = require('./src/config');
const { StatsStore } = require('./src/statsStore');
const { createHeardWatcher } = require('./src/watchers/heardWatcher');
const { createDailyLogWatcher } = require('./src/watchers/dailyLogWatcher');
const { createMailLogWatcher } = require('./src/watchers/mailLogWatcher');
const { createSpoolWatcher } = require('./src/watchers/spoolWatcher');
const { createNetromWatcher } = require('./src/watchers/netromWatcher');
const { createTraceWatcher } = require('./src/watchers/traceWatcher');
const { createHealthMonitor } = require('./src/watchers/healthMonitor');
const { createApiRouter } = require('./src/routes/api');

function isAllowedWsOrigin(req, allowedOrigins = []) {
    const origin = req.headers.origin;
    if (!origin) return true; // Non-browser / same-origin clients that omit Origin

    let parsedOrigin;
    try {
        parsedOrigin = new URL(origin);
    } catch {
        return false;
    }

    const reqHost = String(req.headers.host || '').trim().toLowerCase();
    if (reqHost && parsedOrigin.host.toLowerCase() === reqHost) {
        return true;
    }

    const normalizedAllowed = allowedOrigins.map((o) => String(o).trim().toLowerCase()).filter(Boolean);
    return normalizedAllowed.includes(parsedOrigin.origin.toLowerCase());
}

function createDashboardApp(configOverrides = {}) {
    const config = { ...loadConfig(), ...configOverrides };

    const app = express();
    if (config.trustProxy !== false) {
        app.set('trust proxy', config.trustProxy);
    }
    app.disable('x-powered-by');

    // Read-only security headers (zero extra dependencies)
    app.use((req, res, next) => {
        res.setHeader(
            'Content-Security-Policy',
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'"
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader('Referrer-Policy', 'no-referrer');
        if (config.disallowRobots) {
            res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        }
        next();
    });

    if (config.disallowRobots) {
        app.get('/robots.txt', (req, res) => {
            res.type('text/plain').send('User-agent: *\nDisallow: /\n');
        });
    }

    const server = http.createServer(app);
    const maxWsClients = Math.max(1, Number(config.maxWsClients) || 100);
    const io = new Server(server, {
        maxHttpBufferSize: 1e4, // 10 KB — strictly read-only clients never upload payloads
        allowRequest: (req, callback) => {
            if (!isAllowedWsOrigin(req, config.allowedOrigins)) {
                return callback('Cross-origin WebSocket connection rejected', false);
            }
            if (io.engine && io.engine.clientsCount >= maxWsClients) {
                return callback('Maximum concurrent viewers reached', false);
            }
            return callback(null, true);
        }
    });

    const statsStore = new StatsStore({
        persistPath: config.statsDataPath,
        timeZone: config.logTz
    });

    const heardWatcher = createHeardWatcher({ config, io, statsStore });
    const dailyLogWatcher = createDailyLogWatcher({ config, io, statsStore });
    const mailLogWatcher = createMailLogWatcher({ config, io, statsStore });
    const spoolWatcher = createSpoolWatcher({ config, io });
    const netromWatcher = createNetromWatcher({ config, io });
    const traceWatcher = createTraceWatcher({
        config,
        io,
        statsStore,
        onNetromObservation: (obs) => netromWatcher.recordPassiveObservation(obs)
    });
    const healthMonitor = createHealthMonitor({
        config,
        io,
        getHeardState: () => heardWatcher.getState()
    });

    app.use(
        '/api',
        createApiRouter({
            config,
            statsStore,
            healthMonitor
        })
    );

    app.use(express.static(path.join(__dirname, 'public')));

    // Backfill newly connected / reconnected clients with current state
    io.on('connection', (socket) => {
        const heard = heardWatcher.getState();
        const daily = dailyLogWatcher.getState();
        const mail = mailLogWatcher.getState();
        const trace = traceWatcher.getState();
        const spool = spoolWatcher.getState();
        const netrom = netromWatcher.getState();
        const health = healthMonitor.getState();

        socket.emit('config_info', {
            stationCallsign: config.stationCallsign,
            heardMetricLabel: config.heardMetricLabel,
            logSizeWarnMb: config.logSizeWarnMb,
            staleHeardSeconds: config.staleHeardSeconds,
            readOnly: true
        });
        socket.emit('mheard_update', {
            entries: heard.entries,
            syncedAt: heard.syncedAt || Date.now()
        });
        socket.emit('uptime_update', {
            seconds: heard.uptimeSeconds,
            syncedAt: heard.syncedAt || Date.now()
        });
        socket.emit('log_history', daily.logHistory);
        socket.emit('mbox_users_update', daily.mbox);
        socket.emit('forwarding_update', daily.forwarding);
        socket.emit('mail_history', mail.mailHistory);
        socket.emit('spool_update', spool);
        socket.emit('trace_history', trace.traceHistory);
        socket.emit('ax25_status_update', trace.ax25Status);
        socket.emit('netrom_update', netrom);
        socket.emit('stats_update', statsStore.getSnapshot());
        if (health) socket.emit('health_update', health);
    });

    function closeAll() {
        heardWatcher.close();
        dailyLogWatcher.close();
        mailLogWatcher.close();
        spoolWatcher.close();
        traceWatcher.close();
        netromWatcher.close();
        healthMonitor.close();
        statsStore.close();
    }

    return {
        app,
        server,
        io,
        config,
        statsStore,
        closeAll
    };
}

// Only start listening when invoked directly (`node server.js`)
if (require.main === module) {
    process.on('unhandledRejection', (reason) => {
        console.error('Unhandled promise rejection:', reason);
    });
    process.on('uncaughtException', (err) => {
        console.error('Uncaught exception:', err);
    });

    const dashboard = createDashboardApp();
    const { server, io, config, closeAll } = dashboard;

    server.listen(config.port, config.host, () => {
        console.log(`JNOS Web Console running on http://${config.host}:${config.port} (read-only)`);
    });

    let shuttingDown = false;
    function shutdown(signal) {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`Received ${signal}, shutting down...`);

        closeAll();
        io.close();
        server.close(() => {
            console.log('Shutdown complete.');
            process.exit(0);
        });

        setTimeout(() => {
            console.error('Forced exit after shutdown timeout.');
            process.exit(1);
        }, 5000).unref();
    }

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = { createDashboardApp, isAllowedWsOrigin };
