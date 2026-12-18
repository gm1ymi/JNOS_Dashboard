'use strict';

const fs = require('fs');
const { Tail } = require('tail');
const { parseMailLogLine } = require('../parsers/mailParser');
const { readTailLines } = require('../utils/fileTail');

function createMailLogWatcher({ config, io, statsStore }) {
    let mailTail = null;
    const mailHistory = [];
    let holdEventsSeen = 0;

    function seedRecent() {
        const seedLines = readTailLines(config.mailLogPath, Math.min(50, config.maxLogHistory));
        for (const line of seedLines) {
            try {
                const parsed = parseMailLogLine(line);
                if (!parsed) continue;
                mailHistory.push(parsed);
                if (parsed.isHold) holdEventsSeen += 1;
            } catch (err) {
                console.error('Error seeding mail log line:', err.message);
            }
        }
    }

    function attachTail() {
        if (mailTail) return;
        if (!fs.existsSync(config.mailLogPath)) return;

        seedRecent();

        try {
            mailTail = new Tail(config.mailLogPath, { follow: true, fromBeginning: false });
            mailTail.on('line', (line) => {
                try {
                    const parsed = parseMailLogLine(line);
                    if (!parsed) return;

                    mailHistory.push(parsed);
                    if (mailHistory.length > config.maxLogHistory) mailHistory.shift();
                    if (parsed.isHold) holdEventsSeen += 1;

                    if (statsStore) {
                        statsStore.recordMailEvent(parsed);
                        io.emit('stats_update', statsStore.getSnapshot());
                    }

                    io.emit('mail_update', parsed);
                } catch (err) {
                    console.error('Error processing mail log line:', err.message);
                }
            });
            mailTail.on('error', (err) => {
                console.error('Mail log tail error:', err.message);
            });
        } catch (err) {
            console.error(`Failed to tail ${config.mailLogPath}:`, err.message);
        }
    }

    attachTail();
    const retryInterval = setInterval(attachTail, 30 * 1000);
    retryInterval.unref();

    return {
        getState() {
            return {
                mailHistory,
                holdEventsSeen
            };
        },
        close() {
            clearInterval(retryInterval);
            if (mailTail) {
                mailTail.unwatch();
                mailTail = null;
            }
        }
    };
}

module.exports = { createMailLogWatcher };
