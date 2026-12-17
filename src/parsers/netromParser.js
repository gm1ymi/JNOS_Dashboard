'use strict';

/**
 * Parses an optional JNOS NET/ROM nodes dump file (e.g. from `netrom nodes` or `netrom save`).
 * Handles multiple common JNOS output formats:
 *   1. `ALIAS:CALLSIGN` multi-column table (e.g., `LFALLS:K1YMI-4  NOVNOD:N2NOV-7`)
 *   2. Tabular route dump: `CALLSIGN ALIAS QUALITY NEIGHBOR INTERFACE`
 *   3. `ALIAS:CALLSIGN quality=192 via NEIGHBOR on axip0`
 */
function parseNetromFileContent(content) {
    if (typeof content !== 'string' || !content.trim()) return [];

    const nodes = new Map();
    const lines = content.split(/\r?\n/);

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || /^[-=]+$/.test(line) || /^(nodes|callsign|alias|net\/rom)/i.test(line)) {
            continue;
        }

        // Format A: structured route line "CALLSIGN ALIAS QUALITY NEIGHBOR [INTERFACE]"
        const tabular = line.match(/^([A-Z0-9]+-\d+|[A-Z0-9]{3,7})\s+([A-Z0-9#-]{2,10})\s+(\d{1,3})\s+([A-Z0-9-]+)(?:\s+(\S+))?$/i);
        if (tabular) {
            const callsign = tabular[1].toUpperCase();
            nodes.set(callsign, {
                callsign,
                alias: tabular[2].toUpperCase(),
                quality: parseInt(tabular[3], 10),
                neighbor: tabular[4].toUpperCase(),
                interface: tabular[5] || '',
                source: 'file',
                lastSeen: null
            });
            continue;
        }

        // Format B: one or more ALIAS:CALLSIGN tokens per line (standard `netrom nodes` output)
        const pairRegex = /([A-Z0-9#-]{1,10}):([A-Z0-9]{3,7}(?:-\d{1,2})?)/gi;
        let match;
        let matchedPair = false;
        while ((match = pairRegex.exec(line)) !== null) {
            matchedPair = true;
            const alias = match[1].toUpperCase();
            const callsign = match[2].toUpperCase();
            const existing = nodes.get(callsign);
            nodes.set(callsign, {
                callsign,
                alias,
                quality: existing ? existing.quality : null,
                neighbor: existing ? existing.neighbor : '',
                interface: existing ? existing.interface : '',
                source: 'file',
                lastSeen: null
            });
        }
        if (matchedPair) continue;
    }

    return Array.from(nodes.values());
}

/**
 * Merges nodes loaded from an optional file dump with passive NET/ROM observations
 * captured from trace.log. Passive entries enrich file entries with lastSeen/interface/quality.
 */
function mergeNetromNodes(fileNodes = [], passiveNodes = []) {
    const merged = new Map();

    for (const n of fileNodes) {
        merged.set(n.callsign || n.alias, { ...n });
    }

    for (const p of passiveNodes) {
        const key = p.callsign || p.alias;
        const existing = merged.get(key);
        if (existing) {
            merged.set(key, {
                ...existing,
                alias: existing.alias || p.alias,
                quality: p.quality ?? existing.quality,
                neighbor: p.neighbor || existing.neighbor,
                interface: p.interface || existing.interface,
                lastSeen: p.lastSeen || existing.lastSeen,
                source: 'both'
            });
        } else {
            merged.set(key, { ...p, source: 'trace' });
        }
    }

    return Array.from(merged.values()).sort((a, b) => {
        const qa = a.quality ?? -1;
        const qb = b.quality ?? -1;
        if (qb !== qa) return qb - qa;
        return (a.alias || a.callsign || '').localeCompare(b.alias || b.callsign || '');
    });
}

module.exports = {
    parseNetromFileContent,
    mergeNetromNodes
};
