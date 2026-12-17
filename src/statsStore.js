'use strict';

const fs = require('fs');
const path = require('path');

const BUCKET_MS = 5 * 60 * 1000; // 5-minute intervals
const MAX_BUCKETS = 288; // 24 hours
const MAX_DAYS = 30;

function toDateKey(ms = Date.now()) {
    const d = new Date(ms);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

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

class StatsStore {
    constructor(options = {}) {
        this.persistPath = options.persistPath || '';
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

    _getDay(dateKey = toDateKey(this.now())) {
        if (!this.daily[dateKey]) {
            this.daily[dateKey] = emptyDay(dateKey);
            this._pruneOldDays();
        }
        return this.daily[dateKey];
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
        const day = this._getDay(toDateKey(nowMs));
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
                // Ensure the interface still appears in buckets with 0 so the UI knows it exists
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

        // Also prune buckets older than 24h across all interfaces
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
        const day = this._getDay(entry.dateKey || toDateKey(this.now()));
        if (entry.type === 'queue') day.mailQueued += 1;
        else if (entry.type === 'deliver') day.mailDelivered += 1;
        if (entry.isHold) day.mailHeld += 1;
        this._dirty = true;
    }

    recordMboxLogin(currentCount) {
        const day = this._getDay(toDateKey(this.now()));
        day.mboxLogins += 1;
        if (currentCount > day.peakMboxUsers) day.peakMboxUsers = currentCount;
        this._dirty = true;
    }

    seedMboxDailyStats(loginCount, peakCount) {
        const day = this._getDay(toDateKey(this.now()));
        day.mboxLogins = Math.max(day.mboxLogins, loginCount || 0);
        day.peakMboxUsers = Math.max(day.peakMboxUsers, peakCount || 0);
        this._dirty = true;
    }

    recordAx25Connect(version) {
        const day = this._getDay(toDateKey(this.now()));
        if (version === 'v2.2' || version === 'vr2.2') day.ax25V22Connects += 1;
        else day.ax25V20Connects += 1;
        this._dirty = true;
    }

    getSnapshot() {
        const todayKey = toDateKey(this.now());
        const today = this._getDay(todayKey);

        const dailyList = Object.keys(this.daily)
            .sort()
            .slice(-14)
            .map((k) => {
                const d = this.daily[k];
                return {
                    date: d.date,
                    mailQueued: d.mailQueued,
                    mailDelivered: d.mailDelivered,
                    mailHeld: d.mailHeld,
                    mboxLogins: d.mboxLogins,
                    peakMboxUsers: d.peakMboxUsers,
                    ax25V20Connects: d.ax25V20Connects,
                    ax25V22Connects: d.ax25V22Connects,
                    uniqueStationsCount: d.uniqueStations.length,
                    interfaceBytes: d.interfaceBytes
                };
            });

        return {
            generatedAt: this.now(),
            bucketMinutes: 5,
            today: {
                ...today,
                uniqueStationsCount: today.uniqueStations.length
            },
            interfaces: this.interfaceBuckets,
            daily: dailyList
        };
    }

    load() {
        if (!this.persistPath || !fs.existsSync(this.persistPath)) return;
        try {
            const raw = JSON.parse(fs.readFileSync(this.persistPath, 'utf8'));
            if (raw && typeof raw === 'object') {
                if (raw.interfaceBuckets && typeof raw.interfaceBuckets === 'object') {
                    this.interfaceBuckets = raw.interfaceBuckets;
                }
                if (raw.daily && typeof raw.daily === 'object') {
                    this.daily = raw.daily;
                }
            }
        } catch (err) {
            console.error(`Failed to load stats from ${this.persistPath}:`, err.message);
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
    toDateKey
};
