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

function createApiRouter({ config, statsStore, healthMonitor }) {
    const router = express.Router();

    // Enforce strictly read-only API surface
    router.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.set('Allow', 'GET, HEAD');
            return res.status(405).json({ error: 'Read-only dashboard: method not allowed' });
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
            const raw = await fs.promises.readFile(targetPath, 'utf8');
            const categoryFilter = String(req.query.category || '').trim().toLowerCase();
            const queryFilter = String(req.query.q || '').trim().toLowerCase();
            const limit = Math.min(
                MAX_PAGE_LIMIT,
                Math.max(1, parseInt(req.query.limit, 10) || 500)
            );
            const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);

            const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
            const matched = [];

            for (const line of lines) {
                const category = classifyLogLine(line);
                if (categoryFilter && categoryFilter !== 'all' && category !== categoryFilter) {
                    continue;
                }
                const text = config.redactIps ? redactIpv4(line) : line;
                if (queryFilter && !text.toLowerCase().includes(queryFilter)) {
                    continue;
                }
                matched.push({ category, text });
            }

            const total = matched.length;
            const page = matched.slice(offset, offset + limit);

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
