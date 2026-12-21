'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const {
    isValidDailyLogFilename,
    classifyLogLine,
    redactIpv4
} = require('../parsers/logParser');

const MAX_PAGE_LIMIT = 1000;
const LOG_CACHE_MAX_ENTRIES = 5;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_RATE_KEYS = 2000;

function createApiRouter({ config, statsStore, healthMonitor }) {
    const router = express.Router();

    const maxLogApiBytes = Math.max(1, Number(config.maxLogApiMb) || 25) * 1024 * 1024;
    const rateLimitPerMin = Math.max(1, Number(config.apiRateLimitPerMin) || 60);

    // Small bounded LRU cache for parsed daily log files keyed by filename:mtimeMs:size:redact
    const logCache = new Map();

    // Zero-dependency sliding-window per-IP rate limiter
    const rateBuckets = new Map();

    function checkRateLimit(ip) {
        const now = Date.now();
        const cutoff = now - RATE_WINDOW_MS;
        let timestamps = rateBuckets.get(ip);
        if (!timestamps) {
            if (rateBuckets.size >= MAX_RATE_KEYS) {
                const oldestKey = rateBuckets.keys().next().value;
                if (oldestKey !== undefined) rateBuckets.delete(oldestKey);
            }
            timestamps = [];
            rateBuckets.set(ip, timestamps);
        }

        while (timestamps.length > 0 && timestamps[0] <= cutoff) {
            timestamps.shift();
        }

        if (timestamps.length >= rateLimitPerMin) {
            return false;
        }
        timestamps.push(now);
        return true;
    }

    function getCachedParsedLog(cacheKey) {
        if (!logCache.has(cacheKey)) return null;
        const val = logCache.get(cacheKey);
        // Refresh LRU position
        logCache.delete(cacheKey);
        logCache.set(cacheKey, val);
        return val;
    }

    function setCachedParsedLog(cacheKey, entries) {
        if (logCache.has(cacheKey)) logCache.delete(cacheKey);
        logCache.set(cacheKey, entries);
        while (logCache.size > LOG_CACHE_MAX_ENTRIES) {
            const oldestKey = logCache.keys().next().value;
            logCache.delete(oldestKey);
        }
    }

    // Enforce strictly read-only API surface
    router.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.set('Allow', 'GET, HEAD');
            return res.status(405).json({ error: 'Read-only dashboard: method not allowed' });
        }
        const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
        if (!checkRateLimit(clientIp)) {
            res.set('Retry-After', '60');
            return res.status(429).json({ error: 'Too many requests' });
        }
        return next();
    });

    router.get('/config', (req, res) => {
        res.json({
            stationCallsign: config.stationCallsign,
            heardMetricLabel: config.heardMetricLabel,
            logSizeWarnMb: config.logSizeWarnMb,
            staleHeardSeconds: config.staleHeardSeconds,
            readOnly: true
        });
    });

    router.get('/health', async (req, res) => {
        const current = healthMonitor.getState() || (await healthMonitor.collect());
        res.json(current);
    });

    router.get('/stats', (req, res) => {
        res.json(statsStore.getSnapshot());
    });

    router.get('/logs', async (req, res) => {
        try {
            const entries = await fs.promises.readdir(config.logDir);
            const validFiles = entries.filter((name) => isValidDailyLogFilename(name));

            const withStats = await Promise.all(
                validFiles.map(async (name) => {
                    try {
                        const st = await fs.promises.stat(path.join(config.logDir, name));
                        if (!st.isFile()) return null;
                        return {
                            filename: name,
                            sizeBytes: st.size,
                            mtimeMs: st.mtimeMs
                        };
                    } catch {
                        return null;
                    }
                })
            );

            const sorted = withStats
                .filter(Boolean)
                .sort((a, b) => b.mtimeMs - a.mtimeMs);

            res.json({ files: sorted });
        } catch (err) {
            if (err.code === 'ENOENT') {
                return res.json({ files: [] });
            }
            return res.status(500).json({ error: 'Unable to list daily logs' });
        }
    });

    router.get('/logs/:filename', async (req, res) => {
        const { filename } = req.params;
        if (!isValidDailyLogFilename(filename)) {
            return res.status(400).json({ error: 'Invalid daily log filename format (expected DDMonYY)' });
        }

        const resolvedDir = path.resolve(config.logDir);
        const targetPath = path.resolve(resolvedDir, filename);
        if (!targetPath.startsWith(resolvedDir + path.sep)) {
            return res.status(400).json({ error: 'Invalid log path' });
        }

        try {
            const st = await fs.promises.stat(targetPath);
            if (!st.isFile()) {
                return res.status(404).json({ error: 'Log file not found' });
            }
            if (st.size > maxLogApiBytes) {
                return res.status(413).json({
                    error: `Log file exceeds API read limit (${config.maxLogApiMb || 25} MB)`
                });
            }

            const cacheKey = `${filename}:${st.mtimeMs}:${st.size}:${config.redactIps ? 1 : 0}`;
            let parsedEntries = getCachedParsedLog(cacheKey);

            if (!parsedEntries) {
                const raw = await fs.promises.readFile(targetPath, 'utf8');
                const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
                parsedEntries = lines.map((line) => ({
                    category: classifyLogLine(line),
                    text: config.redactIps ? redactIpv4(line) : line
                }));
                setCachedParsedLog(cacheKey, parsedEntries);
            }

            const categoryFilter = String(req.query.category || '').trim().toLowerCase();
            const queryFilter = String(req.query.q || '').trim().toLowerCase();
            const rawLimit = String(req.query.limit ?? '').trim().toLowerCase();
            const returnAll = rawLimit === 'all' || rawLimit === '0';
            const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);

            const matched = [];
            for (const entry of parsedEntries) {
                if (categoryFilter && categoryFilter !== 'all' && entry.category !== categoryFilter) {
                    continue;
                }
                if (queryFilter && !entry.text.toLowerCase().includes(queryFilter)) {
                    continue;
                }
                matched.push(entry);
            }

            const total = matched.length;
            const limit = returnAll
                ? total
                : Math.min(MAX_PAGE_LIMIT, Math.max(1, parseInt(rawLimit, 10) || 500));
            const page = returnAll ? matched.slice(offset) : matched.slice(offset, offset + limit);

            return res.json({
                filename,
                total,
                offset,
                limit,
                entries: page
            });
        } catch (err) {
            if (err.code === 'ENOENT') {
                return res.status(404).json({ error: 'Log file not found' });
            }
            return res.status(500).json({ error: 'Unable to read log file' });
        }
    });

    return router;
}

module.exports = { createApiRouter };
