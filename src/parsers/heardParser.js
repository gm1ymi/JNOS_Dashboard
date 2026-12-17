'use strict';

/**
 * Converts a whole-second elapsed duration into DD:HH:MM:SS.
 */
function formatElapsed(totalSeconds) {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 0) totalSeconds = 0;
    const pad = (n) => String(n).padStart(2, '0');
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = Math.floor(totalSeconds % 60);
    return `${pad(days)}:${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Parses the contents of JNOS /jnos/AxHeardFile.
 *
 * Line 1 header: "<unix epoch> <JNOS uptime counter in seconds>"
 * Subsequent lines: "<interface> <callsign> <last-heard-tick> <bytes> [extra...]"
 */
function parseHeardFileContent(content) {
    if (typeof content !== 'string' || !content.trim()) return null;

    const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 1) return null;

    const headerParts = lines[0].split(/\s+/);
    const epoch = parseInt(headerParts[0], 10);
    const uptimeSeconds = parseInt(headerParts[1], 10);
    if (!Number.isFinite(uptimeSeconds)) return null;

    const entries = [];
    for (let i = 1; i < lines.length; i++) {
        const parts = lines[i].split(/\s+/);
        if (parts.length < 4) continue;

        const lastHeardTick = parseInt(parts[2], 10);
        if (!Number.isFinite(lastHeardTick)) continue;

        const ageSeconds = Math.max(0, uptimeSeconds - lastHeardTick);
        const countNum = parseInt(parts[3], 10);
        const bytes = Number.isFinite(countNum) ? countNum : 0;

        entries.push({
            callsign: parts[1] || '',
            interface: parts[0] || '',
            ageSeconds,
            time: formatElapsed(ageSeconds),
            bytes,
            packets: parts[3] || '0'
        });
    }

    return {
        epoch: Number.isFinite(epoch) ? epoch : null,
        uptimeSeconds,
        entries
    };
}

module.exports = {
    formatElapsed,
    parseHeardFileContent
};
