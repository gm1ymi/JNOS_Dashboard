'use strict';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAILY_LOG_FILENAME_REGEX = /^\d{2}(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\d{2}$/;

/**
 * Generates JNOS's daily log filename format, e.g. "07Aug26".
 */
function getDailyLogFilename(date = new Date()) {
    const day = String(date.getDate()).padStart(2, '0');
    const monthStr = MONTHS[date.getMonth()];
    const year = String(date.getFullYear()).slice(-2);
    return `${day}${monthStr}${year}`;
}

/**
 * Validates a filename against JNOS daily log naming (DDMonYY).
 */
function isValidDailyLogFilename(filename) {
    return typeof filename === 'string' && DAILY_LOG_FILENAME_REGEX.test(filename);
}

/**
 * Optionally masks IPv4 addresses in log lines when REDACT_IPS=true.
 */
function redactIpv4(text) {
    if (typeof text !== 'string') return '';
    return text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, 'x.x.x.x');
}

function classifyLogLine(line) {
    if (typeof line !== 'string') return 'system';
    if (/\b(?:bbs|mailbox|mbox|fbb|fwd)\b:?/i.test(line)) return 'bbs';
    if (/AX25:|Node:|digipeat|netrom/i.test(line)) return 'ax25';
    if (/TCP:|SMTP:|POP3:|HTTP:|TELNET:/i.test(line)) return 'tcp';
    return 'system';
}

/**
 * Extracts MBOX session login/exit events from a JNOS daily log line.
 * Example:
 *   "22:59:32 44.68.180.11:45266 - MBOX (k1ymi) login"
 *   "23:01:43 44.68.180.11:45266 - MBOX (k1ymi) exit"
 */
function parseMboxSessionEvent(line) {
    if (typeof line !== 'string') return null;
    const m = line.match(/MBOX \(([^)]+)\)\s+(login|exit|disconnect|killed)\b/i);
    if (!m) return null;

    const callsign = m[1].trim().toUpperCase();
    const rawAction = m[2].toLowerCase();
    return {
        callsign,
        action: rawAction === 'login' ? 'login' : 'exit'
    };
}

/**
 * Scans an entire array of daily log lines to reconstruct active MBox users
 * accurately on startup (eliminating the 5-line seeding limitation).
 */
function extractMboxState(lines) {
    const active = new Set();
    let loginCount = 0;
    let peakCount = 0;

    for (const line of lines) {
        const evt = parseMboxSessionEvent(line);
        if (!evt) continue;
        if (evt.action === 'login') {
            active.add(evt.callsign);
            loginCount += 1;
            if (active.size > peakCount) peakCount = active.size;
        } else {
            active.delete(evt.callsign);
        }
    }

    return {
        users: active,
        count: active.size,
        loginCount,
        peakCount
    };
}

/**
 * Extracts the leading HH:MM:SS timestamp from a JNOS daily log line if present.
 */
function extractLogTime(line) {
    const m = typeof line === 'string' && line.match(/^(\d{2}:\d{2}:\d{2})\b/);
    return m ? m[1] : null;
}

/**
 * Parses BBS forwarding activity lines from the daily JNOS log.
 * Examples seen in JNOS 2.0 logs:
 *   "22:59:11 - AT command: mbox kick n2nov+|2106+"
 *   "23:01:13 - fwd: starting k2jji (k2jji,#1)"
 *   "23:02:10 44.x.x.x:23 - MBOX (k2jji) fwd exit"
 *   "23:02:10 - fwd: k2jji failed / timeout / refused"
 */
function parseForwardingEvent(line) {
    if (typeof line !== 'string') return null;
    const time = extractLogTime(line);

    // AT command: mbox kick <partner> (strip optional trailing +|1234+ job tag)
    let m = line.match(/AT command:\s*mbox kick\s+([a-z0-9-]+)(?:\+\|\d+\+)?/i);
    if (m) {
        return { partner: m[1].toUpperCase(), action: 'kick', time, detail: 'mbox kick scheduled' };
    }

    // fwd: starting <partner> (...)
    m = line.match(/\bfwd:\s*starting\s+([a-z0-9-]+)/i);
    if (m) {
        return { partner: m[1].toUpperCase(), action: 'start', time, detail: line.trim() };
    }

    // fwd: <partner> <failure keywords>
    m = line.match(/\bfwd:\s*(?:connect\s+to\s+)?([a-z0-9-]+)\b.*?\b(fail(?:ed)?|timeout|refused|abort(?:ed)?|error|unreachable)\b/i);
    if (m) {
        return { partner: m[1].toUpperCase(), action: 'fail', time, detail: m[2].toLowerCase() };
    }

    // fwd: <partner> <completion keywords>
    m = line.match(/\bfwd:\s*([a-z0-9-]+)\b.*?\b(done|complete(?:d)?|finished|exit|no mail|sent)\b/i);
    if (m) {
        return { partner: m[1].toUpperCase(), action: 'complete', time, detail: m[2].toLowerCase() };
    }

    // MBOX (<partner>) fwd exit / exit while partner is tracked
    m = line.match(/MBOX \(([^)]+)\)\s+fwd\s+(exit|done|complete)/i);
    if (m) {
        return { partner: m[1].trim().toUpperCase(), action: 'complete', time, detail: 'fwd exit' };
    }

    return null;
}

/**
 * Updates an in-memory Map of forwarding partners using a parsed event or raw log line.
 * Returns true if the partner table changed.
 */
function updateForwardingMap(partnerMap, line) {
    const evt = parseForwardingEvent(line);
    if (evt) {
        const prev = partnerMap.get(evt.partner) || {
            partner: evt.partner,
            state: 'idle',
            lastKick: null,
            lastStart: null,
            lastComplete: null,
            lastDetail: '',
            sessionsToday: 0,
            failuresToday: 0
        };

        if (evt.action === 'kick') {
            prev.lastKick = evt.time || prev.lastKick;
            if (prev.state === 'idle') prev.state = 'kicked';
            prev.lastDetail = evt.detail;
        } else if (evt.action === 'start') {
            prev.state = 'active';
            prev.lastStart = evt.time || prev.lastStart;
            prev.sessionsToday += 1;
            prev.lastDetail = 'forwarding';
        } else if (evt.action === 'complete') {
            prev.state = 'ok';
            prev.lastComplete = evt.time || prev.lastComplete;
            prev.lastDetail = evt.detail;
        } else if (evt.action === 'fail') {
            prev.state = 'failed';
            prev.lastComplete = evt.time || prev.lastComplete;
            prev.failuresToday += 1;
            prev.lastDetail = evt.detail;
        }

        partnerMap.set(evt.partner, prev);
        return true;
    }

    // Also close an active forwarding partner if a plain MBOX (<partner>) exit arrives
    const mbox = parseMboxSessionEvent(line);
    if (mbox && mbox.action === 'exit') {
        const existing = partnerMap.get(mbox.callsign);
        if (existing && existing.state === 'active') {
            existing.state = 'ok';
            existing.lastComplete = extractLogTime(line) || existing.lastComplete;
            existing.lastDetail = 'session exit';
            partnerMap.set(mbox.callsign, existing);
            return true;
        }
    }

    return false;
}

function serializeForwardingMap(partnerMap) {
    return Array.from(partnerMap.values()).sort((a, b) => {
        const order = { active: 0, failed: 1, kicked: 2, ok: 3, idle: 4 };
        const diff = (order[a.state] ?? 5) - (order[b.state] ?? 5);
        if (diff !== 0) return diff;
        return a.partner.localeCompare(b.partner);
    });
}

module.exports = {
    DAILY_LOG_FILENAME_REGEX,
    getDailyLogFilename,
    isValidDailyLogFilename,
    redactIpv4,
    classifyLogLine,
    parseMboxSessionEvent,
    extractMboxState,
    extractLogTime,
    parseForwardingEvent,
    updateForwardingMap,
    serializeForwardingMap
};
