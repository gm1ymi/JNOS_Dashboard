'use strict';

function formatMailTimestamp(rawTimestamp) {
    const d = new Date(rawTimestamp);
    if (Number.isNaN(d.getTime())) return rawTimestamp;
    return d.toLocaleTimeString('en-GB');
}

function parseDateKey(rawTimestamp) {
    const d = new Date(rawTimestamp);
    if (Number.isNaN(d.getTime())) return null;
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

/**
 * Parses a line from /jnos/spool/mail.log.
 * Supports:
 *   "Wed Aug  5 12:59:43 2026 queue job 158588 To: wng704@wxalrt From: n2mh%...@k1ymi.ampr.org"
 *   "Wed Aug  5 12:59:52 2026 deliver Msg-Id: Y1H307R_PWXB@n2mh.bbs To: hold From: ... Subject: ..."
 *   "Sun Aug  9 12:01:18 2026 deliver: To: tcpip From: dl5ocd%db0alg.#nds.deu.eu@k1ymi.ampr.org"
 */
function parseMailLogLine(line) {
    if (typeof line !== 'string' || !line.trim()) return null;

    let m = line.match(/^(.+?)\s+queue\s+job\s+(\S+)\s+To:\s*(\S+)\s+From:\s*(\S+)$/);
    if (m) {
        const to = m[3];
        return {
            type: 'queue',
            jobId: m[2],
            msgId: '',
            timestamp: formatMailTimestamp(m[1]),
            rawTimestamp: m[1].trim(),
            dateKey: parseDateKey(m[1]),
            to,
            from: m[4],
            subject: '',
            isHold: to.toLowerCase() === 'hold'
        };
    }

    m = line.match(
        /^(.+?)\s+deliver:?\s*(?:Msg-Id:\s*(\S+)\s+)?To:\s*(\S+)\s+From:\s*(\S+)(?:\s+Subject:\s*(.+))?$/
    );
    if (m) {
        const to = m[3];
        return {
            type: 'deliver',
            jobId: '',
            msgId: m[2] || '',
            timestamp: formatMailTimestamp(m[1]),
            rawTimestamp: m[1].trim(),
            dateKey: parseDateKey(m[1]),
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
        // Mbox message separator: "From <sender> <timestamp...>"
        if (/^From\s+\S+/.test(line)) {
            finalizeCurrent();
            const rest = line.slice(5).trim();
            const spaceIdx = rest.indexOf(' ');
            current = {
                envelopeFrom: spaceIdx === -1 ? rest : rest.slice(0, spaceIdx),
                envelopeDate: spaceIdx === -1 ? '' : rest.slice(spaceIdx + 1).trim(),
                date: '',
                from: '',
                to: '',
                subject: ''
            };
            inHeaders = true;
            lastHeaderKey = '';
            continue;
        }

        if (!current || !inHeaders) continue;

        // First blank line ends the RFC822 header block — skip the entire body
        if (line.trim() === '') {
            inHeaders = false;
            lastHeaderKey = '';
            continue;
        }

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
