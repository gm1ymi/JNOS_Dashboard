'use strict';

const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const { loadConfig } = require('./src/config');
const { createAuthManager } = require('./src/auth');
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
    const auth = createAuthManager({ config });

    if (auth.misconfigured) {
        console.error(
            'AUTH_ENABLED=true but AUTH_USERNAME and AUTH_PASSWORD_HASH (or AUTH_PASSWORD) are not configured. Failing closed!'
        );
    }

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

    const publicDir = path.join(__dirname, 'public');

    // Public assets needed solely to render the login screen
    app.get('/css/style.css', (req, res) => {
        res.sendFile(path.join(publicDir, 'css', 'style.css'));
    });
    app.get('/js/login.js', (req, res) => {
        res.sendFile(path.join(publicDir, 'js', 'login.js'));
    });

    // Login & Logout routes
    const loginBodyParser = express.urlencoded({ extended: false, limit: '2kb' });

    app.get('/login', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        if (!auth.enabled) {
            return res.redirect(302, '/');
        }
        if (auth.misconfigured) {
            return res.status(503).sendFile(path.join(publicDir, 'login.html'));
        }
        if (auth.getSessionFromRequest(req)) {
            return res.redirect(302, '/');
        }
        return res.sendFile(path.join(publicDir, 'login.html'));
    });

    app.post('/login', loginBodyParser, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const wantsJson = String(req.headers.accept || '').includes('application/json');

        if (!isAllowedWsOrigin(req, config.allowedOrigins)) {
            return res.status(403).json({ error: 'Cross-origin request rejected' });
        }

        if (!auth.enabled) {
            return wantsJson ? res.json({ ok: true }) : res.redirect(303, '/');
        }

        if (auth.misconfigured) {
            const msg = 'Authentication is enabled but credentials are not configured.';
            return wantsJson ? res.status(503).json({ error: msg }) : res.redirect(303, '/login?error=config');
        }

        const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
        if (auth.isLockedOut(clientIp)) {
            res.set('Retry-After', '900');
            const msg = 'Too many failed login attempts. Please wait 15 minutes.';
            return wantsJson ? res.status(429).json({ error: msg }) : res.redirect(303, '/login?error=locked');
        }

        const username = String(req.body?.username || '').trim();
        const password = String(req.body?.password || '');

        if (!auth.verifyCredentials(username, password)) {
            auth.recordFailedLogin(clientIp);
            const msg = 'Invalid username or password.';
            return wantsJson ? res.status(401).json({ error: msg }) : res.redirect(303, '/login?error=invalid');
        }

        auth.clearFailedLogins(clientIp);
        const token = auth.createSession(username);
        res.setHeader('Set-Cookie', auth.buildSessionCookie(token, req));
        return wantsJson ? res.json({ ok: true }) : res.redirect(303, '/');
    });

    app.post('/logout', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const wantsJson = String(req.headers.accept || '').includes('application/json');

        if (!isAllowedWsOrigin(req, config.allowedOrigins)) {
            return res.status(403).json({ error: 'Cross-origin request rejected' });
        }

        const session = auth.getSessionFromRequest(req);
        if (session) {
            auth.revokeSession(session.token);
        }
        res.setHeader('Set-Cookie', auth.buildClearCookie(req));
        return wantsJson ? res.json({ ok: true }) : res.redirect(303, '/login');
    });

    // Global authentication gate — protects all HTML, static JS, and /api/* (including /api/health)
    app.use((req, res, next) => {
        if (!auth.enabled) return next();

        if (auth.misconfigured) {
            res.setHeader('Cache-Control', 'no-store');
            if (req.path.startsWith('/api/')) {
                return res.status(503).json({ error: 'Authentication enabled but credentials are not configured' });
            }
            return res.status(503).type('text/plain').send('Dashboard authentication is enabled but credentials are not configured.');
        }

        const session = auth.getSessionFromRequest(req);
        if (session) {
            req.authSession = session;
            res.setHeader('Cache-Control', 'no-store');
            return next();
        }

        res.setHeader('Cache-Control', 'no-store');
        const isPageNavigation =
            (req.method === 'GET' || req.method === 'HEAD') &&
            !req.path.startsWith('/api/') &&
            !req.path.startsWith('/js/') &&
            String(req.headers.accept || '').includes('text/html');

        if (isPageNavigation) {
            return res.redirect(302, '/login');
        }
        return res.status(401).json({ error: 'Authentication required' });
    });

    const server = http.createServer(app);
    const maxWsClients = Math.max(1, Number(config.maxWsClients) || 100);
    const io = new Server(server, {
        maxHttpBufferSize: 1e4, // 10 KB — strictly read-only clients never upload payloads
        allowRequest: (req, callback) => {
            if (!auth.isAuthenticatedRequest(req)) {
                return callback('Authentication required', false);
            }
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

    app.use(express.static(publicDir));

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
            authEnabled: auth.enabled,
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
        auth.close();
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
        auth,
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
    const { server, io, config, auth, closeAll } = dashboard;

    server.listen(config.port, config.host, () => {
        const authStatus = auth.enabled
            ? (auth.misconfigured ? 'auth=MISCONFIGURED (locked)' : 'auth=enabled')
            : 'auth=disabled';
        console.log(`JNOS Web Console running on http://${config.host}:${config.port} (read-only, ${authStatus})`);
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
