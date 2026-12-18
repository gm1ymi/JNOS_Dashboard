'use strict';

const fs = require('fs');
const path = require('path');
const { Tail } = require('tail');
const {
    getDailyLogFilename,
    redactIpv4,
    classifyLogLine,
    parseMboxSessionEvent,
    extractMboxState,
    updateForwardingMap,
    serializeForwardingMap
} = require('../parsers/logParser');

function createDailyLogWatcher({ config, io, statsStore }) {
    let currentTail = null;
    let currentLogPath = '';
    let initialized = false;

    const logHistory = [];
    let mboxUsers = new Set();
    const forwardingMap = new Map();

    function formatLine(rawLine) {
        return config.redactIps ? redactIpv4(rawLine) : rawLine;
    }

    function emitMboxUpdate() {
        io.emit('mbox_users_update', {
            count: mboxUsers.size,
            users: Array.from(mboxUsers).sort()
        });
    }

    function emitForwardingUpdate() {
        io.emit('forwarding_update', serializeForwardingMap(forwardingMap));
    }

    function seedFromFullDay(filePath) {
        try {
            const rawLines = fs
                .readFileSync(filePath, 'utf8')
                .split(/\r?\n/)
                .filter((l) => l.length > 0);

            // Seed MBox user state from the ENTIRE daily log so already-connected
            // users are reflected accurately on server startup.
            const mboxState = extractMboxState(rawLines);
            mboxUsers = mboxState.users;
            if (statsStore) {
                statsStore.seedMboxDailyStats(mboxState.loginCount, mboxState.peakCount);
            }

            // Seed forwarding partner status from the full daily log
            forwardingMap.clear();
            for (const line of rawLines) {
                updateForwardingMap(forwardingMap, line);
            }

            // Seed visible console history with up to 50 recent lines (capped by maxLogHistory)
            const seedCount = Math.min(50, config.maxLogHistory);
            const recent = rawLines.slice(-seedCount);
            logHistory.length = 0;
            for (const line of recent) {
                logHistory.push({
                    category: classifyLogLine(line),
                    text: formatLine(line)
                });
            }
        } catch (err) {
            console.error(`Failed to seed daily log ${filePath}:`, err.message);
        }
    }

    function handleNewLine(rawLine) {
        try {
            if (!rawLine) return;
            const entry = {
                category: classifyLogLine(rawLine),
                text: formatLine(rawLine)
            };

            logHistory.push(entry);
            if (logHistory.length > config.maxLogHistory) logHistory.shift();
            io.emit('jnos_update', entry);

            const mboxEvt = parseMboxSessionEvent(rawLine);
            if (mboxEvt) {
                if (mboxEvt.action === 'login') {
                    mboxUsers.add(mboxEvt.callsign);
                    if (statsStore) statsStore.recordMboxLogin(mboxUsers.size);
                } else {
                    mboxUsers.delete(mboxEvt.callsign);
                }
                emitMboxUpdate();
            }

            if (updateForwardingMap(forwardingMap, rawLine)) {
                emitForwardingUpdate();
            }
        } catch (err) {
            console.error('Error processing daily log line:', err.message);
        }
    }

    function checkAndTail() {
        const expectedFilename = getDailyLogFilename(new Date(), config.logTz);
        const expectedPath = path.join(config.logDir, expectedFilename);

        if (currentLogPath === expectedPath && currentTail) return;
        if (!fs.existsSync(expectedPath)) return;

        if (currentTail) {
            currentTail.unwatch();
            currentTail = null;
        }

        const isRollover = initialized && currentLogPath !== expectedPath;
        currentLogPath = expectedPath;

        if (!initialized) {
            initialized = true;
            seedFromFullDay(currentLogPath);
        } else if (isRollover) {
            for (const p of forwardingMap.values()) {
                p.sessionsToday = 0;
                p.failuresToday = 0;
            }
            emitForwardingUpdate();
        }

        try {
            currentTail = new Tail(currentLogPath, { follow: true, fromBeginning: isRollover });
            currentTail.on('line', handleNewLine);
            currentTail.on('error', (err) => {
                console.error(`Daily log tail error on ${currentLogPath}:`, err.message);
            });
        } catch (err) {
            console.error(`Failed to tail ${currentLogPath}:`, err.message);
        }
    }

    checkAndTail();
    const interval = setInterval(checkAndTail, 30 * 1000);
    interval.unref();

    return {
        getState() {
            return {
                currentLogPath,
                logHistory,
                mbox: {
                    count: mboxUsers.size,
                    users: Array.from(mboxUsers).sort()
                },
                forwarding: serializeForwardingMap(forwardingMap)
            };
        },
        close() {
            clearInterval(interval);
            if (currentTail) {
                currentTail.unwatch();
                currentTail = null;
            }
        }
    };
}

module.exports = { createDailyLogWatcher };
