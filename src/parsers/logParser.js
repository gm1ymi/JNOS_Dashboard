'use strict';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAILY_LOG_FILENAME_REGEX = /^\d{2}(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\d{2}$/;

/**
 * Extracts { year, monthIndex, day } from a Date in 'local', 'utc', or an IANA timezone.
 */
function getDateParts(date = new Date(), timeZone = 'local') {
    const d = date instanceof Date ? date : new Date(date);
    const tz = String(timeZone || 'local').trim();
    const lower = tz.toLowerCase();

    if (!tz || lower === 'local') {
        return {
            year: d.getFullYear(),
            monthIndex: d.getMonth(),
            day: d.getDate()
        };
    }

    if (lower === 'utc' || lower === 'gmt') {
        return {
            year: d.getUTCFullYear(),
            monthIndex: d.getUTCMonth(),
            day: d.getUTCDate()
        };
    }

    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).formatToParts(d);
        const year = parseInt(parts.find((p) => p.type === 'year')?.value, 10);
        const month = parseInt(parts.find((p) => p.type === 'month')?.value, 10);
        const day = parseInt(parts.find((p) => p.type === 'day')?.value, 10);
        if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
            return { year, monthIndex: month - 1, day };
        }
    } catch {
        // Invalid IANA timezone string: fall back cleanly to local time
    }

    return {
        year: d.getFullYear(),
        monthIndex: d.getMonth(),
        day: d.getDate()
    };
}

/**
 * Formats a timestamp/Date as YYYY-MM-DD in the configured timezone.
 */
function toDateKey(dateOrMs = Date.now(), timeZone = 'local') {
    const { year, monthIndex, day } = getDateParts(dateOrMs, timeZone);
    const mm = String(monthIndex + 1).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    return `${year}-${mm}-${dd}`;
}

/**
 * Generates JNOS's daily log filename format, e.g. "07Aug26", in the configured timezone.
 */
function getDailyLogFilename(date = new Date(), timeZone = 'local') {
    const { year, monthIndex, day } = getDateParts(date, timeZone);
    const dd = String(day).padStart(2, '0');
    const monthStr = MONTHS[monthIndex];
    const yy = String(year).slice(-2);
    return `${dd}${monthStr}${yy}`;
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
 * Anchored to the leading HH:MM:SS [peer] - prefix so user-supplied text
 * echoed elsewhere on a log line cannot spoof MBox user state.
 */
function parseMboxSessionEvent(line) {
    if (typeof line !== 'string') return null;
    const m = line.match(
        /^\d{2}:\d{2}:\d{2}\s+(?:\S+\s+)?-\s+MBOX \(([^)]+)\)\s+(login|exit|disconnect|killed)\s*$/i
    );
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
 * Anchored to the leading JNOS timestamp + "-" delimiter to prevent spoofing.
 */
function parseForwardingEvent(line) {
    if (typeof line !== 'string') return null;
    const prefixMatch = line.match(/^(\d{2}:\d{2}:\d{2})\s+(?:\S+\s+)?-\s+(.+)$/);
    if (!prefixMatch) return null;

    const time = prefixMatch[1];
    const body = prefixMatch[2].trim();

    // AT command: mbox kick <partner> (strip optional trailing +|1234+ job tag)
    let m = body.match(/^AT command:\s*mbox kick\s+([a-z0-9-]+)(?:\+\|\d+\+)?\s*$/i);
    if (m) {
        return { partner: m[1].toUpperCase(), action: 'kick', time, detail: 'mbox kick scheduled' };
    }

    // fwd: starting <partner> (...)
    m = body.match(/^fwd:\s*starting\s+([a-z0-9-]+)\b/i);
    if (m) {
        return { partner: m[1].toUpperCase(), action: 'start', time, detail: body };
    }

    // fwd: <partner> <failure keywords>
    m = body.match(
        /^fwd:\s*(?:connect\s+to\s+)?([a-z0-9-]+)\b.*?\b(fail(?:ed)?|timeout|refused|abort(?:ed)?|error|unreachable)\b/i
    );
    if (m) {
        return { partner: m[1].toUpperCase(), action: 'fail', time, detail: m[2].toLowerCase() };
    }

    // fwd: <partner> <completion keywords>
    m = body.match(/^fwd:\s*([a-z0-9-]+)\b.*?\b(done|complete(?:d)?|finished|exit|no mail|sent)\b/i);
    if (m) {
        return { partner: m[1].toUpperCase(), action: 'complete', time, detail: m[2].toLowerCase() };
    }

    // MBOX (<partner>) fwd exit / done / complete
    m = body.match(/^MBOX \(([^)]+)\)\s+fwd\s+(exit|done|complete)\s*$/i);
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
    getDateParts,
    toDateKey,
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
