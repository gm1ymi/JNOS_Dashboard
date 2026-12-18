'use strict';

const fs = require('fs');
const path = require('path');
const { toDateKey } = require('./parsers/logParser');

const BUCKET_MS = 5 * 60 * 1000; // 5-minute intervals
const MAX_BUCKETS = 288; // 24 hours
const MAX_DAYS = 30;
const DAY_MS = 86400 * 1000;
const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function emptyDay(dateKey) {
    return {
        date: dateKey,
        mailQueued: 0,
        mailDelivered: 0,
        mailHeld: 0,
        mboxLogins: 0,
        peakMboxUsers: 0,
        ax25V20Connects: 0,
        ax25V22Connects: 0,
        uniqueStations: [],
        interfaceBytes: {}
    };
}

function safeNonNegInt(val) {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function normalizeDay(dateKey, raw) {
    const base = emptyDay(dateKey);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;

    base.mailQueued = safeNonNegInt(raw.mailQueued);
    base.mailDelivered = safeNonNegInt(raw.mailDelivered);
    base.mailHeld = safeNonNegInt(raw.mailHeld);
    base.mboxLogins = safeNonNegInt(raw.mboxLogins);
    base.peakMboxUsers = safeNonNegInt(raw.peakMboxUsers);
    base.ax25V20Connects = safeNonNegInt(raw.ax25V20Connects);
    base.ax25V22Connects = safeNonNegInt(raw.ax25V22Connects);

    if (Array.isArray(raw.uniqueStations)) {
        base.uniqueStations = Array.from(
            new Set(raw.uniqueStations.filter((s) => typeof s === 'string' && s.trim().length > 0))
        );
    }

    if (raw.interfaceBytes && typeof raw.interfaceBytes === 'object' && !Array.isArray(raw.interfaceBytes)) {
        for (const [iface, val] of Object.entries(raw.interfaceBytes)) {
            if (typeof iface === 'string' && iface.trim()) {
                base.interfaceBytes[iface] = safeNonNegInt(val);
            }
        }
    }

    return base;
}

function normalizeInterfaceBuckets(raw) {
    const normalized = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return normalized;

    for (const [iface, list] of Object.entries(raw)) {
        if (typeof iface !== 'string' || !iface.trim() || !Array.isArray(list)) continue;
        const clean = [];
        for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            const ts = Number(item.ts);
            const delta = safeNonNegInt(item.delta);
            if (Number.isFinite(ts) && ts > 0) {
                clean.push({ ts, delta });
            }
        }
        if (clean.length > 0) {
            normalized[iface] = clean.slice(-MAX_BUCKETS);
        }
    }
    return normalized;
}

class StatsStore {
    constructor(options = {}) {
        this.persistPath = options.persistPath || '';
        this.timeZone = options.timeZone || 'local';
        this.now = options.now || (() => Date.now());

        // Per-station baseline for computing accurate deltas from AxHeardFile
        // Map<"iface::callsign", lastBytes>
        this.prevHeardCounts = new Map();
        this.lastUptime = null;

        // Per-interface 5-minute buckets: { [iface]: [{ ts, delta }] }
        this.interfaceBuckets = {};
        // Daily rollups: { [YYYY-MM-DD]: { ... } }
        this.daily = {};

        this._dirty = false;
        this._flushTimer = null;

        if (this.persistPath) {
            this.load();
            this._flushTimer = setInterval(() => this.flush(), 60 * 1000);
            this._flushTimer.unref();
        }
    }

    _todayKey() {
        return toDateKey(this.now(), this.timeZone);
    }

    /**
     * Validates a candidate YYYY-MM-DD day key and clamps it to [today - MAX_DAYS, today + 1 day].
     * Prevents malformed or ancient log timestamps from creating bogus buckets and pruning real days.
     */
    _clampDateKey(candidateKey) {
        const today = this._todayKey();
        if (typeof candidateKey !== 'string' || !DATE_KEY_REGEX.test(candidateKey)) {
            return today;
        }
        const candMs = Date.parse(`${candidateKey}T00:00:00Z`);
        const todayMs = Date.parse(`${today}T00:00:00Z`);
        if (!Number.isFinite(candMs) || !Number.isFinite(todayMs)) {
            return today;
        }
        if (candMs < todayMs - MAX_DAYS * DAY_MS || candMs > todayMs + DAY_MS) {
            return today;
        }
        return candidateKey;
    }

    _getDay(dateKey = this._todayKey()) {
        const safeKey = this._clampDateKey(dateKey);
        if (!this.daily[safeKey]) {
            this.daily[safeKey] = emptyDay(safeKey);
            this._pruneOldDays();
        }
        return this.daily[safeKey];
    }

    _pruneOldDays() {
        const keys = Object.keys(this.daily).sort();
        while (keys.length > MAX_DAYS) {
            const oldest = keys.shift();
            delete this.daily[oldest];
        }
    }

    /**
     * Ingests a parsed AxHeardFile snapshot and computes per-interface traffic deltas.
     * Gracefully handles JNOS restarts (counter resets) without producing negative spikes.
     */
    recordHeardSnapshot(parsed) {
        if (!parsed || !Array.isArray(parsed.entries)) return { restarted: false };

        const nowMs = this.now();
        const bucketTs = Math.floor(nowMs / BUCKET_MS) * BUCKET_MS;
        const day = this._getDay(this._todayKey());
        const stationSet = new Set(day.uniqueStations);

        const isFirstSample = this.lastUptime === null;
        const restarted = !isFirstSample && parsed.uptimeSeconds < this.lastUptime;
        this.lastUptime = parsed.uptimeSeconds;

        const ifaceDeltas = {};

        for (const entry of parsed.entries) {
            if (entry.callsign) stationSet.add(entry.callsign);

            const key = `${entry.interface}::${entry.callsign}`;
            const currentVal = Number(entry.bytes) || 0;
            const prevVal = this.prevHeardCounts.get(key);
            this.prevHeardCounts.set(key, currentVal);

            // Skip baseline diff on very first load so historical totals don't create a fake spike
            if (isFirstSample || prevVal === undefined) {
                if (!this.interfaceBuckets[entry.interface]) {
                    this.interfaceBuckets[entry.interface] = [{ ts: bucketTs, delta: 0 }];
                }
                continue;
            }

            let delta = 0;
            if (restarted || currentVal < prevVal) {
                delta = currentVal;
            } else {
                delta = currentVal - prevVal;
            }

            if (delta > 0) {
                ifaceDeltas[entry.interface] = (ifaceDeltas[entry.interface] || 0) + delta;
            } else if (!this.interfaceBuckets[entry.interface]) {
                this.interfaceBuckets[entry.interface] = [{ ts: bucketTs, delta: 0 }];
            }
        }

        day.uniqueStations = Array.from(stationSet);

        for (const [iface, delta] of Object.entries(ifaceDeltas)) {
            if (!this.interfaceBuckets[iface]) this.interfaceBuckets[iface] = [];
            const list = this.interfaceBuckets[iface];
            const last = list[list.length - 1];
            if (last && last.ts === bucketTs) {
                last.delta += delta;
            } else {
                list.push({ ts: bucketTs, delta });
                while (list.length > MAX_BUCKETS) list.shift();
            }

            day.interfaceBytes[iface] = (day.interfaceBytes[iface] || 0) + delta;
        }

        const cutoff = nowMs - MAX_BUCKETS * BUCKET_MS;
        for (const iface of Object.keys(this.interfaceBuckets)) {
            const list = this.interfaceBuckets[iface];
            while (list.length > 1 && list[0].ts < cutoff) {
                list.shift();
            }
        }

        this._dirty = true;
        return { restarted, ifaceDeltas };
    }

    recordMailEvent(entry) {
        if (!entry) return;
        const day = this._getDay(this._clampDateKey(entry.dateKey));
        if (entry.type === 'queue') day.mailQueued += 1;
        else if (entry.type === 'deliver') day.mailDelivered += 1;
        if (entry.isHold) day.mailHeld += 1;
        this._dirty = true;
    }

    recordMboxLogin(currentCount) {
        const day = this._getDay(this._todayKey());
        day.mboxLogins += 1;
        if (currentCount > day.peakMboxUsers) day.peakMboxUsers = currentCount;
        this._dirty = true;
    }

    seedMboxDailyStats(loginCount, peakCount) {
        const day = this._getDay(this._todayKey());
        day.mboxLogins = Math.max(day.mboxLogins, loginCount || 0);
        day.peakMboxUsers = Math.max(day.peakMboxUsers, peakCount || 0);
        this._dirty = true;
    }

    recordAx25Connect(version) {
        const day = this._getDay(this._todayKey());
        if (version === 'v2.2' || version === 'vr2.2') day.ax25V22Connects += 1;
        else day.ax25V20Connects += 1;
        this._dirty = true;
    }

    getSnapshot() {
        const today = this._getDay(this._todayKey());

        const dailyList = Object.keys(this.daily)
            .sort()
            .slice(-14)
            .map((k) => {
                const d = this.daily[k];
                const uniqueCount = Array.isArray(d.uniqueStations) ? d.uniqueStations.length : 0;
                return {
                    date: d.date,
                    mailQueued: d.mailQueued,
                    mailDelivered: d.mailDelivered,
                    mailHeld: d.mailHeld,
                    mboxLogins: d.mboxLogins,
                    peakMboxUsers: d.peakMboxUsers,
                    ax25V20Connects: d.ax25V20Connects,
                    ax25V22Connects: d.ax25V22Connects,
                    uniqueStationsCount: uniqueCount,
                    interfaceBytes: d.interfaceBytes
                };
            });

        return {
            generatedAt: this.now(),
            bucketMinutes: 5,
            today: {
                ...today,
                uniqueStationsCount: Array.isArray(today.uniqueStations) ? today.uniqueStations.length : 0
            },
            interfaces: this.interfaceBuckets,
            daily: dailyList
        };
    }

    load() {
        if (!this.persistPath || !fs.existsSync(this.persistPath)) return;
        try {
            const raw = JSON.parse(fs.readFileSync(this.persistPath, 'utf8'));
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;

            this.interfaceBuckets = normalizeInterfaceBuckets(raw.interfaceBuckets);
            this.daily = {};

            if (raw.daily && typeof raw.daily === 'object' && !Array.isArray(raw.daily)) {
                for (const [key, dayVal] of Object.entries(raw.daily)) {
                    if (!DATE_KEY_REGEX.test(key)) continue;
                    this.daily[key] = normalizeDay(key, dayVal);
                }
                this._pruneOldDays();
            }
        } catch (err) {
            console.error(`Failed to load stats from ${this.persistPath}, starting fresh:`, err.message);
            this.interfaceBuckets = {};
            this.daily = {};
        }
    }

    flush() {
        if (!this.persistPath || !this._dirty) return;
        try {
            const dir = path.dirname(this.persistPath);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            const tmpPath = `${this.persistPath}.tmp`;
            fs.writeFileSync(
                tmpPath,
                JSON.stringify(
                    {
                        savedAt: this.now(),
                        interfaceBuckets: this.interfaceBuckets,
                        daily: this.daily
                    },
                    null,
                    2
                ),
                'utf8'
            );
            fs.renameSync(tmpPath, this.persistPath);
            this._dirty = false;
        } catch (err) {
            console.error(`Failed to persist stats to ${this.persistPath}:`, err.message);
        }
    }

    close() {
        if (this._flushTimer) {
            clearInterval(this._flushTimer);
            this._flushTimer = null;
        }
        this.flush();
    }
}

module.exports = {
    StatsStore,
    toDateKey,
    normalizeDay
};
