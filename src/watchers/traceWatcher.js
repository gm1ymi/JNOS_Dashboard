'use strict';

const fs = require('fs');
const { Tail } = require('tail');
const {
    parseTraceHeader,
    parseAx25Frame,
    classifyTraceLine,
    Ax25SessionTracker,
    parseNetromRoutingHeader,
    parseNetromRoutingEntry
} = require('../parsers/traceParser');
const { readTailLines } = require('../utils/fileTail');

function createTraceWatcher({ config, io, statsStore, onNetromObservation }) {
    let traceTail = null;
    const traceHistory = [];
    const tracker = new Ax25SessionTracker({
        ttlSeconds: config.ax25SessionTtlSeconds
    });

    // Rolling context across multi-line JNOS trace frames
    let currentContext = {
        interface: '',
        direction: '',
        frameType: null,
        callsigns: [],
        inNetromBroadcast: false,
        netromOriginator: ''
    };

    function processLine(line, { live = true } = {}) {
        try {
            if (typeof line !== 'string') return;
            const header = parseTraceHeader(line);
            if (header) {
                currentContext = {
                    interface: header.interface,
                    direction: header.direction,
                    frameType: null,
                    callsigns: [],
                    inNetromBroadcast: false,
                    netromOriginator: ''
                };
            }

            const axFrame = parseAx25Frame(line);
            if (axFrame) {
                currentContext.frameType = axFrame.frameType;
                currentContext.callsigns = [axFrame.src, axFrame.dst];
                currentContext.inNetromBroadcast = false;

                const result = tracker.processFrame(axFrame, currentContext.interface);
                if (result.changed && live) {
                    if (result.event === 'connect' && statsStore && result.session) {
                        statsStore.recordAx25Connect(result.session.version);
                        io.emit('stats_update', statsStore.getSnapshot());
                    }
                    io.emit('ax25_status_update', tracker.getSummary());
                }
            }

            const nrHeader = parseNetromRoutingHeader(line);
            if (nrHeader) {
                currentContext.inNetromBroadcast = true;
                currentContext.netromOriginator = nrHeader.originatorAlias;
                if (onNetromObservation) {
                    const srcCall = currentContext.callsigns[0] || '';
                    onNetromObservation({
                        callsign: srcCall || nrHeader.originatorAlias,
                        alias: nrHeader.originatorAlias,
                        neighbor: srcCall || nrHeader.originatorAlias,
                        quality: null,
                        interface: currentContext.interface,
                        lastSeen: Date.now()
                    });
                }
            } else if (currentContext.inNetromBroadcast) {
                const nrEntry = parseNetromRoutingEntry(line);
                if (nrEntry && onNetromObservation) {
                    onNetromObservation({
                        ...nrEntry,
                        interface: currentContext.interface,
                        lastSeen: Date.now()
                    });
                }
            }

            const meta = classifyTraceLine(line, currentContext);
            const entry = {
                text: line,
                kind: meta.kind,
                interface: meta.interface,
                direction: meta.direction,
                frameType: meta.frameType,
                callsigns: meta.callsigns
            };

            traceHistory.push(entry);
            if (traceHistory.length > config.maxLogHistory) traceHistory.shift();

            if (live) {
                io.emit('trace_update', entry);
            }
        } catch (err) {
            console.error('Error processing trace log line:', err.message);
        }
    }

    function seedRecent() {
        const seedLines = readTailLines(config.traceLogPath, Math.min(80, config.maxLogHistory));
        for (const line of seedLines) {
            processLine(line, { live: false });
        }
    }

    function attachTail() {
        if (traceTail) return;
        if (!fs.existsSync(config.traceLogPath)) return;

        seedRecent();

        try {
            traceTail = new Tail(config.traceLogPath, { follow: true, fromBeginning: false });
            traceTail.on('line', (line) => processLine(line, { live: true }));
            traceTail.on('error', (err) => {
                console.error('Trace log tail error:', err.message);
            });
        } catch (err) {
            console.error(`Failed to tail ${config.traceLogPath}:`, err.message);
        }
    }

    attachTail();
    const retryInterval = setInterval(attachTail, 30 * 1000);
    retryInterval.unref();

    // Periodically prune stale AX.25 links (e.g., missed DISC frames)
    const pruneInterval = setInterval(() => {
        if (tracker.pruneStale()) {
            io.emit('ax25_status_update', tracker.getSummary());
        }
    }, 60 * 1000);
    pruneInterval.unref();

    return {
        getState() {
            return {
                traceHistory,
                ax25Status: tracker.getSummary()
            };
        },
        close() {
            clearInterval(retryInterval);
            clearInterval(pruneInterval);
            if (traceTail) {
                traceTail.unwatch();
                traceTail = null;
            }
        }
    };
}

module.exports = { createTraceWatcher };
