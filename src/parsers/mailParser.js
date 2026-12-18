'use strict';

const MONTH_MAP = {
    jan: '01',
    feb: '02',
    mar: '03',
    apr: '04',
    may: '05',
    jun: '06',
    jul: '07',
    aug: '08',
    sep: '09',
    oct: '10',
    nov: '11',
    dec: '12'
};

// Strict JNOS ctime timestamp prefix, e.g. "Wed Aug  5 12:59:43 2026"
const CTIME_PARTS_REGEX =
    /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{2}:\d{2}:\d{2})\s+(\d{4})$/i;

const MAIL_TS =
    '((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\\s+\\d{1,2}\\s+\\d{2}:\\d{2}:\\d{2}\\s+\\d{4})';

const QUEUE_REGEX = new RegExp(
    `^${MAIL_TS}\\s+queue\\s+job\\s+(\\S+)\\s+To:\\s*(\\S+)\\s+From:\\s*(\\S+)\\s*$`
);

const DELIVER_REGEX = new RegExp(
    `^${MAIL_TS}\\s+deliver:?\\s*(?:Msg-Id:\\s*(\\S+)\\s+)?To:\\s*(\\S+)\\s+From:\\s*(\\S+)(?:\\s+Subject:\\s*(.+))?$`
);

// Strict mbox "From " envelope separator with ctime timestamp (optional TZ token before year)
const MBOX_FROM_REGEX =
    /^From\s+(\S+)\s+((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}(?:\s+\S+)?\s+\d{4})\s*$/;

function parseCtimeMetadata(rawTimestamp) {
    const trimmed = String(rawTimestamp || '').trim();
    const m = trimmed.match(CTIME_PARTS_REGEX);
    if (!m) {
        return { time: trimmed, dateKey: null };
    }
    const mm = MONTH_MAP[m[1].toLowerCase()];
    const dd = String(parseInt(m[2], 10)).padStart(2, '0');
    const time = m[3];
    const yyyy = m[4];
    return {
        time,
        dateKey: `${yyyy}-${mm}-${dd}`
    };
}

function formatMailTimestamp(rawTimestamp) {
    const meta = parseCtimeMetadata(rawTimestamp);
    return meta.time;
}

/**
 * Parses a line from /jnos/spool/mail.log.
 * Anchored strictly to JNOS's leading ctime timestamp so a crafted Subject
 * containing "queue job ... To: ... From: ..." cannot spoof a queue entry.
 */
function parseMailLogLine(line) {
    if (typeof line !== 'string' || !line.trim()) return null;

    let m = line.match(QUEUE_REGEX);
    if (m) {
        const meta = parseCtimeMetadata(m[1]);
        const to = m[3];
        return {
            type: 'queue',
            jobId: m[2],
            msgId: '',
            timestamp: meta.time,
            rawTimestamp: m[1].trim(),
            dateKey: meta.dateKey,
            to,
            from: m[4],
            subject: '',
            isHold: to.toLowerCase() === 'hold'
        };
    }

    m = line.match(DELIVER_REGEX);
    if (m) {
        const meta = parseCtimeMetadata(m[1]);
        const to = m[3];
        return {
            type: 'deliver',
            jobId: '',
            msgId: m[2] || '',
            timestamp: meta.time,
            rawTimestamp: m[1].trim(),
            dateKey: meta.dateKey,
            to,
            from: m[4],
            subject: (m[5] || '').trim(),
            isHold: to.toLowerCase() === 'hold'
        };
    }

    return null;
}

/**
 * Parses ONLY the mbox envelope & RFC822 header block of each message in JNOS
 * /jnos/spool/mail/hold.txt (stops at the first blank line of every message so
 * message body contents are never retained or exposed).
 *
 * A new mbox separator is recognized ONLY at file start or immediately after a
 * blank line AND only when it matches a valid mbox `From <addr> <ctime>` line,
 * preventing body lines starting with "From " from splitting messages or leaking text.
 *
 * Returns { count, messages: [{ number, date, from, to, subject }] }.
 */
function parseHoldMboxHeaders(content, { maxMessages = 200 } = {}) {
    if (typeof content !== 'string' || !content.trim()) {
        return { count: 0, messages: [] };
    }

    const lines = content.split(/\r?\n/);
    const messages = [];
    let current = null;
    let inHeaders = false;
    let atMessageBoundary = true;
    let lastHeaderKey = '';
    let count = 0;

    function finalizeCurrent() {
        if (!current) return;
        count += 1;
        if (messages.length < maxMessages) {
            messages.push({
                number: count,
                date: current.date || current.envelopeDate || '',
                from: current.from || current.envelopeFrom || '',
                to: current.to || '',
                subject: current.subject || '(no subject)'
            });
        }
        current = null;
    }

    for (const line of lines) {
        const isBlank = line.trim() === '';

        // Only treat a line as an mbox message separator at start-of-file or right after a blank line,
        // and only when it matches a full mbox From_ envelope line with a ctime timestamp.
        if (atMessageBoundary && !isBlank) {
            const fromMatch = line.match(MBOX_FROM_REGEX);
            if (fromMatch) {
                finalizeCurrent();
                current = {
                    envelopeFrom: fromMatch[1],
                    envelopeDate: fromMatch[2].trim(),
                    date: '',
                    from: '',
                    to: '',
                    subject: ''
                };
                inHeaders = true;
                atMessageBoundary = false;
                lastHeaderKey = '';
                continue;
            }
        }

        if (isBlank) {
            if (inHeaders) {
                inHeaders = false;
                lastHeaderKey = '';
            }
            atMessageBoundary = true;
            continue;
        }

        atMessageBoundary = false;

        if (!current || !inHeaders) continue;

        // Folded header continuation line
        if (/^[ \t]+/.test(line) && lastHeaderKey) {
            const cont = line.trim();
            if (cont && Object.prototype.hasOwnProperty.call(current, lastHeaderKey)) {
                current[lastHeaderKey] = current[lastHeaderKey]
                    ? `${current[lastHeaderKey]} ${cont}`
                    : cont;
            }
            continue;
        }

        const colonIdx = line.indexOf(':');
        if (colonIdx === -1) {
            lastHeaderKey = '';
            continue;
        }

        const key = line.slice(0, colonIdx).trim().toLowerCase();
        const value = line.slice(colonIdx + 1).trim();

        if (key === 'from' || key === 'to' || key === 'subject' || key === 'date') {
            current[key] = value;
            lastHeaderKey = key;
        } else {
            lastHeaderKey = '';
        }
    }

    finalizeCurrent();
    return { count, messages };
}

module.exports = {
    formatMailTimestamp,
    parseMailLogLine,
    parseHoldMboxHeaders
};
