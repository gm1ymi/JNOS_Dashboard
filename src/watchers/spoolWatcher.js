'use strict';

const fs = require('fs');
const path = require('path');
const { parseHoldMboxHeaders } = require('../parsers/mailParser');

/**
 * Strictly read-only JNOS spool monitor.
 * - For /jnos/spool/mqueue/: inspects directory counts and file metadata ONLY
 *   (never reads outbound .txt message body files).
 * - For /jnos/spool/mail/hold.txt: parses ONLY message count & RFC822 headers
 *   (Date/From/To/Subject) when EXPOSE_HOLD_HEADERS=true — never message bodies.
 */
function createSpoolWatcher({ config, io }) {
    let lastState = {
        mqueueCount: 0,
        mqueueOldestAgeSeconds: 0,
        mqueueAvailable: false,
        holdFileBytes: 0,
        holdHasMessages: false,
        holdCount: 0,
        holdMessages: [],
        holdMtimeMs: 0,
        checkedAt: 0
    };

    let cachedHoldPath = '';
    let cachedHoldMtimeMs = -1;
    let cachedHoldSize = -1;
    let cachedHoldParsed = { count: 0, messages: [] };

    async function scan() {
        const now = Date.now();
        let mqueueCount = 0;
        let oldestMtimeMs = Infinity;
        let mqueueAvailable = false;

        try {
            const entries = await fs.promises.readdir(config.mqueueDir);
            mqueueAvailable = true;
            const wrkFiles = entries.filter((name) => name.toLowerCase().endsWith('.wrk'));
            mqueueCount = wrkFiles.length;

            for (const name of wrkFiles) {
                try {
                    const st = await fs.promises.stat(path.join(config.mqueueDir, name));
                    if (st.mtimeMs < oldestMtimeMs) oldestMtimeMs = st.mtimeMs;
                } catch {
                    // File may have been delivered between readdir and stat
                }
            }
        } catch {
            mqueueAvailable = false;
        }

        let holdPath = '';
        let holdFileBytes = 0;
        let holdMtimeMs = 0;
        for (const candidate of ['hold.txt', 'hold']) {
            const candidatePath = path.join(config.mailSpoolDir, candidate);
            try {
                const st = await fs.promises.stat(candidatePath);
                if (st.isFile()) {
                    holdPath = candidatePath;
                    holdFileBytes = st.size;
                    holdMtimeMs = st.mtimeMs;
                    break;
                }
            } catch {
                // Not present
            }
        }

        let holdCount = 0;
        let holdMessages = [];

        if (holdPath && holdFileBytes > 0) {
            if (
                holdPath !== cachedHoldPath ||
                holdMtimeMs !== cachedHoldMtimeMs ||
                holdFileBytes !== cachedHoldSize
            ) {
                try {
                    const raw = await fs.promises.readFile(holdPath, 'utf8');
                    cachedHoldParsed = parseHoldMboxHeaders(raw);
                    cachedHoldPath = holdPath;
                    cachedHoldMtimeMs = holdMtimeMs;
                    cachedHoldSize = holdFileBytes;
                } catch {
                    cachedHoldParsed = { count: 0, messages: [] };
                }
            }
            holdCount = cachedHoldParsed.count;
            holdMessages = config.exposeHoldHeaders !== false ? cachedHoldParsed.messages : [];
        } else {
            cachedHoldPath = '';
            cachedHoldMtimeMs = -1;
            cachedHoldSize = -1;
            cachedHoldParsed = { count: 0, messages: [] };
        }

        const mqueueOldestAgeSeconds =
            mqueueCount > 0 && Number.isFinite(oldestMtimeMs)
                ? Math.max(0, Math.floor((now - oldestMtimeMs) / 1000))
                : 0;

        const nextState = {
            mqueueCount,
            mqueueOldestAgeSeconds,
            mqueueAvailable,
            holdFileBytes,
            holdHasMessages: holdFileBytes > 0 || holdCount > 0,
            holdCount,
            holdMessages,
            holdMtimeMs,
            checkedAt: now
        };

        const changed =
            nextState.mqueueCount !== lastState.mqueueCount ||
            nextState.holdFileBytes !== lastState.holdFileBytes ||
            nextState.holdCount !== lastState.holdCount ||
            nextState.holdMtimeMs !== lastState.holdMtimeMs ||
            nextState.mqueueAvailable !== lastState.mqueueAvailable ||
            Math.abs(nextState.mqueueOldestAgeSeconds - lastState.mqueueOldestAgeSeconds) >= 15;

        lastState = nextState;
        if (changed) {
            io.emit('spool_update', lastState);
        }
    }

    scan();
    const interval = setInterval(scan, 15 * 1000);
    interval.unref();

    return {
        getState() {
            return lastState;
        },
        close() {
            clearInterval(interval);
        }
    };
}

module.exports = { createSpoolWatcher };
