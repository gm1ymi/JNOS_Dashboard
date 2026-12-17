'use strict';

const fs = require('fs');
const { parseNetromFileContent, mergeNetromNodes } = require('../parsers/netromParser');

function createNetromWatcher({ config, io }) {
    let fileNodes = [];
    const passiveNodes = new Map();
    let emitTimer = null;

    function getNodes() {
        return mergeNetromNodes(fileNodes, Array.from(passiveNodes.values()));
    }

    function scheduleEmit() {
        if (emitTimer) return;
        emitTimer = setTimeout(() => {
            emitTimer = null;
            io.emit('netrom_update', getNodes());
        }, 500);
        emitTimer.unref();
    }

    function loadFile() {
        if (!config.netromFilePath || !fs.existsSync(config.netromFilePath)) return;
        fs.readFile(config.netromFilePath, 'utf8', (err, data) => {
            if (err) return;
            fileNodes = parseNetromFileContent(data);
            io.emit('netrom_update', getNodes());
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

    return {
        recordPassiveObservation(node) {
            if (!node || (!node.callsign && !node.alias)) return;
            const key = node.callsign || node.alias;
            const prev = passiveNodes.get(key) || {};
            passiveNodes.set(key, {
                callsign: node.callsign || prev.callsign || '',
                alias: node.alias || prev.alias || '',
                quality: node.quality ?? prev.quality ?? null,
                neighbor: node.neighbor || prev.neighbor || '',
                interface: node.interface || prev.interface || '',
                lastSeen: node.lastSeen || Date.now()
            });
            scheduleEmit();
        },
        getState() {
            return getNodes();
        },
        close() {
            if (emitTimer) clearTimeout(emitTimer);
            if (config.netromFilePath) {
                fs.unwatchFile(config.netromFilePath);
            }
        }
    };
}

module.exports = { createNetromWatcher };
