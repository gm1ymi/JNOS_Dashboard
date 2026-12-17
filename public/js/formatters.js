// Shared formatting & DOM safety helpers (vanilla ES module)

export function formatElapsed(totalSeconds) {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 0) totalSeconds = 0;
    const pad = (n) => String(n).padStart(2, '0');
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = Math.floor(totalSeconds % 60);
    return `${pad(days)}:${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

export function formatShortDuration(totalSeconds) {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '0s';
    if (totalSeconds < 60) return `${Math.floor(totalSeconds)}s`;
    if (totalSeconds < 3600) {
        const m = Math.floor(totalSeconds / 60);
        const s = Math.floor(totalSeconds % 60);
        return `${m}m ${s}s`;
    }
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    return `${h}h ${m}m`;
}

export function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatNumber(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value ?? '');
    return n.toLocaleString('en-US');
}

export function truncateSender(from) {
    if (!from) return '';
    const idx = from.search(/[%@]/);
    return idx === -1 ? from : from.slice(0, idx);
}

export function baseCallsign(callsign) {
    return String(callsign || '')
        .trim()
        .toUpperCase()
        .replace(/-\d+$/, '');
}

export function qrzUrl(callsign) {
    const base = baseCallsign(callsign);
    if (!/^[A-Z0-9]{3,8}$/.test(base)) return null;
    return `https://www.qrz.com/db/${encodeURIComponent(base)}`;
}

export function isNearBottom(el, thresholdPx = 28) {
    return el.scrollHeight - el.scrollTop - el.clientHeight <= thresholdPx;
}

export function downloadTextFile(filename, content) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}
