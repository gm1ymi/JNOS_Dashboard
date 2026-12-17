'use strict';

const fs = require('fs');
const { parseHeardFileContent } = require('../parsers/heardParser');

function createHeardWatcher({ config, io, statsStore }) {
    let lastHeardList = [];
    let lastUptimeSeconds = 0;
    let lastSyncEpochMs = 0;
    let lastMtimeMs = 0;

    function processHeardFile() {
        if (!fs.existsSync(config.heardFilePath)) return;

        fs.stat(config.heardFilePath, (statErr, stats) => {
            if (!statErr && stats) {
                lastMtimeMs = stats.mtimeMs;
            }
        });

        fs.readFile(config.heardFilePath, 'utf8', (err, data) => {
            if (err) return;
            const parsed = parseHeardFileContent(data);
            if (!parsed) return;

            const prevUptime = lastUptimeSeconds;
            lastHeardList = parsed.entries;
            lastUptimeSeconds = parsed.uptimeSeconds;
            lastSyncEpochMs = Date.now();

            const result = statsStore ? statsStore.recordHeardSnapshot(parsed) : { restarted: false };

            io.emit('mheard_update', {
                entries: lastHeardList,
                syncedAt: lastSyncEpochMs
            });
            io.emit('uptime_update', {
                seconds: lastUptimeSeconds,
                syncedAt: lastSyncEpochMs
            });

            if (result.restarted && prevUptime > 0) {
                io.emit('jnos_restart', {
                    previousUptime: prevUptime,
                    newUptime: lastUptimeSeconds,
                    detectedAt: lastSyncEpochMs
                });
            }

            if (statsStore) {
                io.emit('stats_update', statsStore.getSnapshot());
            }
        });
    }

    fs.watchFile(config.heardFilePath, { interval: 2000 }, (curr, prev) => {
        if (curr.mtimeMs !== prev.mtimeMs || curr.size !== prev.size) {
            processHeardFile();
        }
    });

    processHeardFile();

    return {
        getState() {
            return {
                entries: lastHeardList,
                uptimeSeconds: lastUptimeSeconds,
                syncedAt: lastSyncEpochMs,
                lastMtimeMs
            };
        },
        close() {
            fs.unwatchFile(config.heardFilePath);
        }
    };
}

module.exports = { createHeardWatcher };
