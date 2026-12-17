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

module.exports = {
    formatMailTimestamp,
    parseMailLogLine
};
