'use strict';

const fs = require('fs');
const path = require('path');
const { getDailyLogFilename } = require('../parsers/logParser');

async function safeStat(filePath) {
    if (!filePath) return { exists: false, sizeBytes: 0, mtimeMs: 0 };
    try {
        const st = await fs.promises.stat(filePath);
        return {
            exists: true,
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs
        };
    } catch {
        return { exists: false, sizeBytes: 0, mtimeMs: 0 };
    }
}

async function safeStatfs(targetPath) {
    if (typeof fs.promises.statfs !== 'function') return null;
    try {
        const s = await fs.promises.statfs(targetPath);
        const totalBytes = s.blocks * s.bsize;
        const freeBytes = s.bavail * s.bsize;
        const usedBytes = Math.max(0, totalBytes - freeBytes);
        const usedPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
        return { totalBytes, freeBytes, usedBytes, usedPercent };
    } catch {
        return null;
    }
}

function createHealthMonitor({ config, io, getHeardState }) {
    const startedAt = Date.now();
    let lastHealth = null;

    async function collect() {
        const now = Date.now();
        const dailyLogPath = path.join(config.logDir, getDailyLogFilename(new Date(now), config.logTz));

        const [traceStat, mailStat, dailyStat, heardStat, disk] = await Promise.all([
            safeStat(config.traceLogPath),
            safeStat(config.mailLogPath),
            safeStat(dailyLogPath),
            safeStat(config.heardFilePath),
            safeStatfs(config.logDir).then((res) => res || safeStatfs(path.dirname(config.heardFilePath)))
        ]);

        const warnBytes = config.logSizeWarnMb * 1024 * 1024;
        const heardAgeSeconds = heardStat.exists
            ? Math.max(0, Math.floor((now - heardStat.mtimeMs) / 1000))
            : null;
        const isHeardStale =
            !heardStat.exists ||
            (heardAgeSeconds !== null && heardAgeSeconds > config.staleHeardSeconds);

        const warnings = [];
        if (traceStat.sizeBytes >= warnBytes) {
            warnings.push(`trace.log exceeds ${config.logSizeWarnMb} MB`);
        }
        if (mailStat.sizeBytes >= warnBytes) {
            warnings.push(`mail.log exceeds ${config.logSizeWarnMb} MB`);
        }
        if (disk && disk.usedPercent >= 90) {
            warnings.push(`Filesystem usage is ${disk.usedPercent}%`);
        }
        if (isHeardStale) {
            warnings.push(
                heardStat.exists
                    ? `AxHeardFile stale (${heardAgeSeconds}s since update)`
                    : 'AxHeardFile not found'
            );
        }

        const heardState = getHeardState ? getHeardState() : { uptimeSeconds: 0 };

        lastHealth = {
            status: warnings.length === 0 ? 'ok' : 'degraded',
            checkedAt: now,
            dashboardUptimeSeconds: Math.floor((now - startedAt) / 1000),
            jnosUptimeSeconds: heardState.uptimeSeconds || 0,
            connectedClients: io && io.engine ? io.engine.clientsCount : 0,
            staleHeard: isHeardStale,
            heardAgeSeconds,
            logSizeWarnMb: config.logSizeWarnMb,
            files: {
                traceLog: { ...traceStat, warn: traceStat.sizeBytes >= warnBytes },
                mailLog: { ...mailStat, warn: mailStat.sizeBytes >= warnBytes },
                dailyLog: { ...dailyStat, filename: path.basename(dailyLogPath) },
                heardFile: heardStat
            },
            disk,
            warnings
        };

        if (io) {
            io.emit('health_update', lastHealth);
        }

        return lastHealth;
    }

    collect();
    const interval = setInterval(collect, 30 * 1000);
    interval.unref();

    return {
        collect,
        getState() {
            if (!lastHealth) return null;
            const heardState = getHeardState ? getHeardState() : { uptimeSeconds: 0 };
            return {
                ...lastHealth,
                dashboardUptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
                jnosUptimeSeconds: heardState.uptimeSeconds || lastHealth.jnosUptimeSeconds || 0,
                connectedClients: io && io.engine ? io.engine.clientsCount : 0
            };
        },
        close() {
            clearInterval(interval);
        }
    };
}

module.exports = { createHealthMonitor };
