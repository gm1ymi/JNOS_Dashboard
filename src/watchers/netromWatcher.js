'use strict';

const fs = require('fs');
const { parseNetromFileContent, mergeNetromNodes } = require('../parsers/netromParser');

function createNetromWatcher({ config, io, now = () => Date.now() }) {
    const maxPassiveNodes = Math.max(1, Number(config.netromMaxPassiveNodes) || 500);
    const passiveTtlMs = Math.max(1000, (Number(config.netromPassiveTtlSeconds) || 86400) * 1000);

    let fileNodes = [];
    const passiveNodes = new Map();
    let emitTimer = null;
    let lastEmittedSignature = '';

    function pruneExpired() {
        const cutoff = now() - passiveTtlMs;
        let removed = false;
        for (const [key, node] of passiveNodes.entries()) {
            if ((node.lastSeen || 0) < cutoff) {
                passiveNodes.delete(key);
                removed = true;
            }
        }
        return removed;
    }

    function evictOldestIfFull(incomingKey) {
        if (passiveNodes.has(incomingKey) || passiveNodes.size < maxPassiveNodes) return;
        let oldestKey = null;
        let oldestSeen = Infinity;
        for (const [key, node] of passiveNodes.entries()) {
            const seen = node.lastSeen || 0;
            if (seen < oldestSeen) {
                oldestSeen = seen;
                oldestKey = key;
            }
        }
        if (oldestKey !== null) {
            passiveNodes.delete(oldestKey);
        }
    }

    function getNodes() {
        pruneExpired();
        return mergeNetromNodes(fileNodes, Array.from(passiveNodes.values()));
    }

    function emitIfChanged() {
        const nodes = getNodes();
        const sig = JSON.stringify(nodes);
        if (sig === lastEmittedSignature) return;
        lastEmittedSignature = sig;
        io.emit('netrom_update', nodes);
    }

    function scheduleEmit() {
        if (emitTimer) return;
        emitTimer = setTimeout(() => {
            emitTimer = null;
            emitIfChanged();
        }, 1000);
        emitTimer.unref();
    }

    function loadFile() {
        if (!config.netromFilePath || !fs.existsSync(config.netromFilePath)) return;
        fs.readFile(config.netromFilePath, 'utf8', (err, data) => {
            if (err) return;
            fileNodes = parseNetromFileContent(data);
            emitIfChanged();
        });
    }

    if (config.netromFilePath) {
        fs.watchFile(config.netromFilePath, { interval: 5000 }, (curr, prev) => {
            if (curr.mtimeMs !== prev.mtimeMs || curr.size !== prev.size) {
                loadFile();
            }
        });
        loadFile();
    }

    const cleanupInterval = setInterval(() => {
        if (pruneExpired()) emitIfChanged();
    }, 5 * 60 * 1000);
    cleanupInterval.unref();

    return {
        recordPassiveObservation(node) {
            if (!node || (!node.callsign && !node.alias)) return;
            pruneExpired();
            const key = node.callsign || node.alias;
            evictOldestIfFull(key);

            const prev = passiveNodes.get(key) || {};
            passiveNodes.set(key, {
                callsign: node.callsign || prev.callsign || '',
                alias: node.alias || prev.alias || '',
                quality: node.quality ?? prev.quality ?? null,
                neighbor: node.neighbor || prev.neighbor || '',
                interface: node.interface || prev.interface || '',
                lastSeen: node.lastSeen || now()
            });
            scheduleEmit();
        },
        getState() {
            return getNodes();
        },
        close() {
            clearInterval(cleanupInterval);
            if (emitTimer) clearTimeout(emitTimer);
            if (config.netromFilePath) {
                fs.unwatchFile(config.netromFilePath);
            }
        }
    };
}

module.exports = { createNetromWatcher };
