'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Strictly read-only JNOS spool monitor.
 * Inspects directory counts and file metadata ONLY — never reads private message
 * body files (*.txt) in mqueue or personal mailboxes.
 */
function createSpoolWatcher({ config, io }) {
    let lastState = {
        mqueueCount: 0,
        mqueueOldestAgeSeconds: 0,
        mqueueAvailable: false,
        holdFileBytes: 0,
        holdHasMessages: false,
        holdMtimeMs: 0,
        checkedAt: 0
    };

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

        let holdFileBytes = 0;
        let holdMtimeMs = 0;
        for (const candidate of ['hold.txt', 'hold']) {
            try {
                const st = await fs.promises.stat(path.join(config.mailSpoolDir, candidate));
                if (st.isFile()) {
                    holdFileBytes = st.size;
                    holdMtimeMs = st.mtimeMs;
                    break;
                }
            } catch {
                // Not present
            }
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
            holdHasMessages: holdFileBytes > 0,
            holdMtimeMs,
            checkedAt: now
        };

        const changed =
            nextState.mqueueCount !== lastState.mqueueCount ||
            nextState.holdFileBytes !== lastState.holdFileBytes ||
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
