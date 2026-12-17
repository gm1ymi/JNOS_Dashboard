'use strict';

/**
 * Parses a JNOS trace header line, e.g.:
 *   "Fri Aug  7 22:44:10 2026 - vhf sent:"
 *   "Fri Aug  7 22:59:11 2026 - axip0 recv:"
 */
function parseTraceHeader(line) {
    if (typeof line !== 'string') return null;
    const m = line.match(/^([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+-\s+(\S+)\s+(sent|recv|rx|tx):/i);
    if (!m) return null;

    const dir = m[3].toLowerCase();
    return {
        rawTimestamp: m[1],
        interface: m[2],
        direction: dir === 'sent' || dir === 'tx' ? 'tx' : 'rx'
    };
}

/**
 * Parses an AX.25 summary line from trace.log, e.g.:
 *   "AX25: K1YMI->LFALLS SABME(P)"
 *   "AX25: K1YMI-4->MAIL UI pid=Text"
 *   "AX25: N2NOV-7->K1YMI-7 v DIGI1 I(S=0,R=1) pid=Text"
 */
function parseAx25Frame(line) {
    if (typeof line !== 'string') return null;
    const m = line.match(/^AX25:\s+([A-Z0-9-]+)->([A-Z0-9-]+)(?:\s+v\s+(.+?))?\s+(SABME|SABM|DISC|UA|DM|UI|XID|SREJ|RR|RNR|REJ|FRMR|I)\b(.*)$/i);
    if (!m) return null;

    const frameType = m[4].toUpperCase();
    let version = null;
    if (frameType === 'SABME' || frameType === 'XID' || frameType === 'SREJ') version = 'v2.2';
    else if (frameType === 'SABM') version = 'v2.0';

    return {
        src: m[1].toUpperCase(),
        dst: m[2].toUpperCase(),
        digipeaters: m[3] ? m[3].trim().split(/\s+/) : [],
        frameType,
        version,
        rest: (m[5] || '').trim(),
        isUi: frameType === 'UI'
    };
}

/**
 * Classifies a raw trace.log line for frontend syntax highlighting and filtering.
 */
function classifyTraceLine(line, currentContext = {}) {
    const header = parseTraceHeader(line);
    if (header) {
        return {
            kind: 'header',
            interface: header.interface,
            direction: header.direction,
            frameType: null,
            callsigns: []
        };
    }

    const ax = parseAx25Frame(line);
    if (ax) {
        return {
            kind: 'ax25',
            interface: currentContext.interface || '',
            direction: currentContext.direction || '',
            frameType: ax.frameType,
            version: ax.version,
            callsigns: [ax.src, ax.dst]
        };
    }

    if (/^NET\/ROM\s+Routing:/i.test(line)) {
        return {
            kind: 'netrom',
            interface: currentContext.interface || '',
            direction: currentContext.direction || '',
            frameType: 'NETROM',
            callsigns: []
        };
    }

    if (/^KISS:/i.test(line)) {
        return {
            kind: 'kiss',
            interface: currentContext.interface || '',
            direction: currentContext.direction || '',
            frameType: 'KISS',
            callsigns: []
        };
    }

    return {
        kind: 'payload',
        interface: currentContext.interface || '',
        direction: currentContext.direction || '',
        frameType: currentContext.frameType || null,
        callsigns: currentContext.callsigns || []
    };
}

/**
 * Tracks multiple concurrent AX.25 connected-mode links from trace.log frames.
 * Keyed by canonical endpoint pair so a DISC on one link never wipes other active links.
 */
class Ax25SessionTracker {
    constructor(options = {}) {
        this.ttlMs = (options.ttlSeconds || 900) * 1000;
        this.xidHintTtlMs = (options.xidHintTtlSeconds || 60) * 1000;
        this.now = options.now || (() => Date.now());
        this.sessions = new Map();
        // Tracks pre-connect XID parameter negotiation so a subsequent SABM
        // (AX.25 v2.2 in modulo-8 mode) is recognized as v2.2.
        this.xidHints = new Map();
    }

    static makeKey(a, b) {
        return [a.toUpperCase(), b.toUpperCase()].sort().join('<->');
    }

    processFrame(frame, iface = '') {
        if (!frame) return { changed: false, event: null };
        const ts = this.now();
        const key = Ax25SessionTracker.makeKey(frame.src, frame.dst);

        if (frame.frameType === 'XID') {
            this.xidHints.set(key, ts);
            const existing = this.sessions.get(key);
            if (existing) {
                existing.lastActivityAt = ts;
                existing.frames += 1;
                if (iface && !existing.interface) existing.interface = iface;
                if (existing.version !== 'v2.2') {
                    existing.version = 'v2.2';
                    return { changed: true, event: 'upgrade', session: existing };
                }
                return { changed: true, event: 'activity', session: existing };
            }
            return { changed: false, event: null };
        }

        if (frame.frameType === 'SABM' || frame.frameType === 'SABME') {
            const hintTs = this.xidHints.get(key);
            const hasRecentXid = hintTs !== undefined && (ts - hintTs) <= this.xidHintTtlMs;
            const version = frame.frameType === 'SABME' || hasRecentXid ? 'v2.2' : 'v2.0';
            if (hasRecentXid) this.xidHints.delete(key);

            const session = {
                id: key,
                src: frame.src,
                dst: frame.dst,
                interface: iface || (this.sessions.get(key)?.interface || ''),
                version,
                state: 'connecting',
                connectedAt: ts,
                lastActivityAt: ts,
                frames: 1
            };
            this.sessions.set(key, session);
            return { changed: true, event: 'connect', session };
        }

        if (frame.frameType === 'UA') {
            const existing = this.sessions.get(key);
            if (existing && existing.state === 'connecting') {
                existing.state = 'connected';
                existing.lastActivityAt = ts;
                existing.frames += 1;
                if (iface && !existing.interface) existing.interface = iface;
                return { changed: true, event: 'established', session: existing };
            }
            return { changed: false, event: null };
        }

        if (frame.frameType === 'DISC' || frame.frameType === 'DM') {
            this.xidHints.delete(key);
            if (this.sessions.has(key)) {
                const removed = this.sessions.get(key);
                this.sessions.delete(key);
                return { changed: true, event: 'disconnect', session: removed };
            }
            return { changed: false, event: null };
        }

        if (['I', 'RR', 'RNR', 'REJ', 'SREJ'].includes(frame.frameType)) {
            const existing = this.sessions.get(key);
            if (existing) {
                existing.lastActivityAt = ts;
                existing.frames += 1;
                if (existing.state === 'connecting') existing.state = 'connected';
                if (iface && !existing.interface) existing.interface = iface;
                if (frame.frameType === 'SREJ' && existing.version !== 'v2.2') {
                    existing.version = 'v2.2';
                    return { changed: true, event: 'upgrade', session: existing };
                }
                return { changed: true, event: 'activity', session: existing };
            }

            // Adopt mid-stream v2.2 sessions if SREJ is observed after dashboard startup
            if (frame.frameType === 'SREJ') {
                const session = {
                    id: key,
                    src: frame.src,
                    dst: frame.dst,
                    interface: iface || '',
                    version: 'v2.2',
                    state: 'connected',
                    connectedAt: ts,
                    lastActivityAt: ts,
                    frames: 1
                };
                this.sessions.set(key, session);
                return { changed: true, event: 'upgrade', session };
            }
        }

        return { changed: false, event: null };
    }

    pruneStale() {
        const nowTs = this.now();
        const cutoff = nowTs - this.ttlMs;
        let removed = false;
        for (const [key, session] of this.sessions.entries()) {
            if (session.lastActivityAt < cutoff) {
                this.sessions.delete(key);
                removed = true;
            }
        }
        const xidCutoff = nowTs - this.xidHintTtlMs;
        for (const [key, hintTs] of this.xidHints.entries()) {
            if (hintTs < xidCutoff) this.xidHints.delete(key);
        }
        return removed;
    }

    getSummary() {
        this.pruneStale();
        const sessions = Array.from(this.sessions.values()).sort(
            (a, b) => b.lastActivityAt - a.lastActivityAt
        );
        const latest = sessions[0]
            ? { callsign: sessions[0].src, dst: sessions[0].dst, version: sessions[0].version }
            : { callsign: null, dst: null, version: 'none' };

        return {
            activeCount: sessions.length,
            callsign: latest.callsign,
            version: latest.version,
            sessions
        };
    }
}

/**
 * Passively extracts NET/ROM routing broadcast metadata from trace.log lines.
 * Supports headers like:
 *   "NET/ROM Routing: LFALLS"
 * And route entry lines like:
 *   "        N2NOV-7  (NOVNOD) via N2NOV-7  q=192"
 *   "        W2XO-1   XONOD    via N2MH-8   qual 144"
 */
function parseNetromRoutingHeader(line) {
    if (typeof line !== 'string') return null;
    const m = line.match(/^NET\/ROM\s+Routing:\s*(\S+)/i);
    return m ? { originatorAlias: m[1].toUpperCase() } : null;
}

function parseNetromRoutingEntry(line) {
    if (typeof line !== 'string') return null;
    // Pattern 1: CALLSIGN (ALIAS) via NEIGHBOR q=192
    let m = line.match(/^\s*([A-Z0-9-]+)\s+\(?([A-Z0-9#-]{1,10})\)?\s+via\s+([A-Z0-9-]+)\s+(?:q=|qual(?:ity)?\s*=?\s*)(\d{1,3})/i);
    if (m) {
        return {
            callsign: m[1].toUpperCase(),
            alias: m[2].toUpperCase(),
            neighbor: m[3].toUpperCase(),
            quality: parseInt(m[4], 10)
        };
    }

    // Pattern 2: ALIAS:CALLSIGN via NEIGHBOR q=192
    m = line.match(/^\s*([A-Z0-9#-]{1,10}):([A-Z0-9-]+)\s+via\s+([A-Z0-9-]+)\s+(?:q=|qual(?:ity)?\s*=?\s*)(\d{1,3})/i);
    if (m) {
        return {
            alias: m[1].toUpperCase(),
            callsign: m[2].toUpperCase(),
            neighbor: m[3].toUpperCase(),
            quality: parseInt(m[4], 10)
        };
    }

    return null;
}

module.exports = {
    parseTraceHeader,
    parseAx25Frame,
    classifyTraceLine,
    Ax25SessionTracker,
    parseNetromRoutingHeader,
    parseNetromRoutingEntry
};
