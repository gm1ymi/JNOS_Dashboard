'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Lightweight zero-dependency .env parser.
 * Supports KEY=VALUE lines, single/double quoted values, and # comments.
 */
function parseEnvFile(filePath) {
    const result = {};
    if (!fs.existsSync(filePath)) return result;

    try {
        const content = fs.readFileSync(filePath, 'utf8');
        for (const rawLine of content.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            const eqIdx = line.indexOf('=');
            if (eqIdx === -1) continue;

            const key = line.slice(0, eqIdx).trim();
            let val = line.slice(eqIdx + 1).trim();
            if (
                (val.startsWith('"') && val.endsWith('"')) ||
                (val.startsWith("'") && val.endsWith("'"))
            ) {
                val = val.slice(1, -1);
            }
            result[key] = val;
        }
    } catch (err) {
        console.error(`Failed to parse ${filePath}:`, err.message);
    }
    return result;
}

function loadJsonConfig(filePath) {
    if (!fs.existsSync(filePath)) return {};
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err) {
        console.error(`Failed to parse ${filePath}:`, err.message);
        return {};
    }
}

function parseBool(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    if (typeof val === 'boolean') return val;
    const lower = String(val).trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(lower)) return true;
    if (['0', 'false', 'no', 'off'].includes(lower)) return false;
    return fallback;
}

function parsePositiveInt(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const n = parseInt(val, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseTrustProxy(val) {
    if (val === undefined || val === null || val === '' || val === false) return false;
    if (val === true) return true;
    if (typeof val === 'number' && Number.isInteger(val) && val >= 0) return val;
    const s = String(val).trim();
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    if (s.toLowerCase() === 'loopback') return 'loopback';
    return parseBool(s, false);
}

function parseList(val) {
    if (Array.isArray(val)) {
        return val.map((item) => String(item).trim()).filter(Boolean);
    }
    if (typeof val !== 'string' || !val.trim()) return [];
    return val.split(',').map((item) => item.trim()).filter(Boolean);
}

function parseTriState(val, fallback = 'auto') {
    if (val === undefined || val === null || val === '') return fallback;
    if (typeof val === 'boolean') return val;
    const lower = String(val).trim().toLowerCase();
    if (lower === 'auto') return 'auto';
    if (['1', 'true', 'yes', 'on'].includes(lower)) return true;
    if (['0', 'false', 'no', 'off'].includes(lower)) return false;
    return fallback;
}

function loadConfig(options = {}) {
    const baseDir = options.baseDir || path.resolve(__dirname, '..');
    const env = options.env || process.env;
    const dotEnv = parseEnvFile(path.join(baseDir, '.env'));
    const jsonCfg = loadJsonConfig(path.join(baseDir, 'config.json'));

    const pick = (envKey, jsonKey, fallback) => {
        if (env[envKey] !== undefined && env[envKey] !== '') return env[envKey];
        if (dotEnv[envKey] !== undefined && dotEnv[envKey] !== '') return dotEnv[envKey];
        if (jsonCfg[jsonKey] !== undefined && jsonCfg[jsonKey] !== '') return jsonCfg[jsonKey];
        return fallback;
    };

    return {
        port: parsePositiveInt(pick('PORT', 'port', 3000), 3000),
        host: String(pick('HOST', 'host', '0.0.0.0')),
        stationCallsign: String(pick('STATION_CALLSIGN', 'stationCallsign', '')).trim(),
        logTz: String(pick('LOG_TZ', 'logTz', 'local')).trim() || 'local',
        logDir: String(pick('LOG_DIR', 'logDir', '/jnos/logs')),
        heardFilePath: String(pick('HEARD_FILE_PATH', 'heardFilePath', '/jnos/AxHeardFile')),
        mailLogPath: String(pick('MAIL_LOG_PATH', 'mailLogPath', '/jnos/spool/mail.log')),
        traceLogPath: String(pick('TRACE_LOG_PATH', 'traceLogPath', '/jnos/trace.log')),
        mqueueDir: String(pick('MQUEUE_DIR', 'mqueueDir', '/jnos/spool/mqueue')),
        mailSpoolDir: String(pick('MAIL_SPOOL_DIR', 'mailSpoolDir', '/jnos/spool/mail')),
        netromFilePath: String(pick('NETROM_FILE_PATH', 'netromFilePath', '')).trim(),
        statsDataPath: String(pick('STATS_DATA_PATH', 'statsDataPath', '')).trim(),
        maxLogHistory: parsePositiveInt(pick('MAX_LOG_HISTORY', 'maxLogHistory', 200), 200),
        ax25SessionTtlSeconds: parsePositiveInt(
            pick('AX25_SESSION_TTL_SECONDS', 'ax25SessionTtlSeconds', 900),
            900
        ),
        netromMaxPassiveNodes: parsePositiveInt(
            pick('NETROM_MAX_PASSIVE_NODES', 'netromMaxPassiveNodes', 500),
            500
        ),
        netromPassiveTtlSeconds: parsePositiveInt(
            pick('NETROM_PASSIVE_TTL_SECONDS', 'netromPassiveTtlSeconds', 86400),
            86400
        ),
        staleHeardSeconds: parsePositiveInt(
            pick('STALE_HEARD_SECONDS', 'staleHeardSeconds', 900),
            900
        ),
        logSizeWarnMb: parsePositiveInt(pick('LOG_SIZE_WARN_MB', 'logSizeWarnMb', 50), 50),
        maxLogApiMb: parsePositiveInt(pick('MAX_LOG_API_MB', 'maxLogApiMb', 25), 25),
        apiRateLimitPerMin: parsePositiveInt(
            pick('API_RATE_LIMIT_PER_MIN', 'apiRateLimitPerMin', 60),
            60
        ),
        maxWsClients: parsePositiveInt(pick('MAX_WS_CLIENTS', 'maxWsClients', 100), 100),
        allowedOrigins: parseList(pick('ALLOWED_ORIGINS', 'allowedOrigins', '')),
        heardMetricLabel: String(pick('HEARD_METRIC_LABEL', 'heardMetricLabel', 'Bytes')).trim() || 'Bytes',
        exposeHoldHeaders: parseBool(pick('EXPOSE_HOLD_HEADERS', 'exposeHoldHeaders', true), true),
        redactIps: parseBool(pick('REDACT_IPS', 'redactIps', false), false),
        disallowRobots: parseBool(pick('DISALLOW_ROBOTS', 'disallowRobots', true), true),
        trustProxy: parseTrustProxy(pick('TRUST_PROXY', 'trustProxy', false)),
        authEnabled: parseTriState(pick('AUTH_ENABLED', 'authEnabled', 'auto'), 'auto'),
        authUsername: String(pick('AUTH_USERNAME', 'authUsername', '')).trim(),
        authPasswordHash: String(pick('AUTH_PASSWORD_HASH', 'authPasswordHash', '')).trim(),
        authPassword: String(pick('AUTH_PASSWORD', 'authPassword', '')),
        authSessionHours: parsePositiveInt(pick('AUTH_SESSION_HOURS', 'authSessionHours', 24), 24),
        authMaxFailedAttempts: parsePositiveInt(
            pick('AUTH_MAX_FAILED_ATTEMPTS', 'authMaxFailedAttempts', 5),
            5
        ),
        authCookieSecure: parseTriState(pick('AUTH_COOKIE_SECURE', 'authCookieSecure', 'auto'), 'auto')
    };
}

module.exports = {
    loadConfig,
    parseEnvFile,
    parseTrustProxy
};
