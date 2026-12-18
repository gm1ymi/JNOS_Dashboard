import { formatElapsed } from './formatters.js';
import { createAlertsManager } from './alerts.js';
import { createConsolePanel } from './consolePanel.js';
import { createTracePanel } from './tracePanel.js';
import { createHeardPanel } from './heardPanel.js';
import { createBbsPanel } from './bbsPanel.js';
import { createNetromPanel } from './netromPanel.js';
import { createChartsPanel } from './chartsPanel.js';

const THEME_STORAGE_KEY = 'jnos_dashboard_theme_v1';

const socket = window.io();

const stationTitleEl = document.getElementById('station-title');
const uptimeEl = document.getElementById('uptime');
const ax25StatusEl = document.getElementById('ax25-status');
const mboxUsersEl = document.getElementById('mbox-users');
const spoolBadgeEl = document.getElementById('spool-badge');
const healthBadgeEl = document.getElementById('health-badge');
const connStatusEl = document.getElementById('conn-status');
const themeSelectEl = document.getElementById('theme-select');
const logoutBtn = document.getElementById('logout-btn');

const alerts = createAlertsManager();
const consolePanel = createConsolePanel();
const tracePanel = createTracePanel();
const heardPanel = createHeardPanel();
const bbsPanel = createBbsPanel();
const netromPanel = createNetromPanel();
const chartsPanel = createChartsPanel();

// --- Theme Selector ---
function applyTheme(theme) {
    const allowed = new Set(['phosphor', 'amber', 'dark']);
    const chosen = allowed.has(theme) ? theme : 'phosphor';
    document.documentElement.setAttribute('data-theme', chosen);
    themeSelectEl.value = chosen;
    try {
        localStorage.setItem(THEME_STORAGE_KEY, chosen);
    } catch {
        // Ignore storage errors
    }
}

try {
    applyTheme(localStorage.getItem(THEME_STORAGE_KEY) || 'phosphor');
} catch {
    applyTheme('phosphor');
}

themeSelectEl.addEventListener('change', () => applyTheme(themeSelectEl.value));

// --- Tabs ---
function activateTab(tabGroup, tabId) {
    document.querySelectorAll(`.tab-bar[data-tab-group="${tabGroup}"] .tab-btn`).forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tab === tabId);
    });
    document.querySelectorAll(`.tab-pane[data-tab-group="${tabGroup}"]`).forEach((pane) => {
        pane.classList.toggle('active', pane.id === tabId);
    });
}

document.querySelectorAll('.tab-bar').forEach((bar) => {
    bar.addEventListener('click', (e) => {
        const btn = e.target.closest('.tab-btn');
        if (!btn) return;
        activateTab(bar.dataset.tabGroup, btn.dataset.tab);
    });
});

// Header quick-jump links to relevant tabs
ax25StatusEl.addEventListener('click', () => activateTab('left-bottom', 'tab-netrom'));
healthBadgeEl.addEventListener('click', () => activateTab('right-bottom', 'tab-health'));
spoolBadgeEl.addEventListener('click', () => activateTab('right-bottom', 'tab-held'));
document.getElementById('spool-hold-indicator')?.addEventListener('click', () => activateTab('right-bottom', 'tab-held'));

// --- Panel Maximize / Restore ---
let maximizedPanel = null;

function setMaximizedPanel(panelEl) {
    if (maximizedPanel && maximizedPanel !== panelEl) {
        maximizedPanel.classList.remove('maximized');
    }
    if (panelEl && panelEl !== maximizedPanel) {
        panelEl.classList.add('maximized');
        maximizedPanel = panelEl;
    } else if (maximizedPanel) {
        maximizedPanel.classList.remove('maximized');
        maximizedPanel = null;
    }
}

document.querySelectorAll('.maximize-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
        const panel = document.getElementById(btn.dataset.panel);
        if (panel) setMaximizedPanel(panel);
    });
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        if (maximizedPanel) setMaximizedPanel(null);
        consolePanel.closeModal();
        alerts.closeModal();
    }
});

// --- Uptime Ticker ---
let uptimeBaseSeconds = 0;
let uptimeBaseSyncedAt = Date.now();
let hasUptime = false;

function renderUptime() {
    if (!hasUptime) return;
    const elapsed = Math.max(0, Math.floor((Date.now() - uptimeBaseSyncedAt) / 1000));
    uptimeEl.textContent = `Uptime: ${formatElapsed(uptimeBaseSeconds + elapsed)}`;
}

setInterval(renderUptime, 1000);

// --- Socket Connection State (uses CSS class toggle so reconnects stay reliable) ---
socket.on('connect', () => {
    connStatusEl.classList.remove('disconnected');
    connStatusEl.title = 'Connected (live WebSocket)';
});

socket.on('disconnect', () => {
    connStatusEl.classList.add('disconnected');
    connStatusEl.title = 'Disconnected — retrying...';
});

socket.on('connect_error', (err) => {
    if (err && /authentication required/i.test(String(err.message || ''))) {
        window.location.assign('/login');
    }
});

logoutBtn.addEventListener('click', async () => {
    try {
        await fetch('/logout', {
            method: 'POST',
            headers: { Accept: 'application/json' }
        });
    } finally {
        window.location.assign('/login');
    }
});

// --- Config Info ---
socket.on('config_info', (cfg) => {
    if (!cfg) return;
    if (cfg.stationCallsign) {
        stationTitleEl.textContent = `${cfg.stationCallsign} — JNOS 2.0 Console`;
        document.title = `${cfg.stationCallsign} JNOS 2.0 Terminal`;
    }
    if (cfg.heardMetricLabel) {
        heardPanel.setMetricLabel(cfg.heardMetricLabel);
        chartsPanel.setMetricLabel(cfg.heardMetricLabel);
    }
    logoutBtn.classList.toggle('hidden', !cfg.authEnabled);
});

// --- Data Subscriptions ---
socket.on('uptime_update', (payload) => {
    const seconds = typeof payload === 'number' ? payload : payload?.seconds;
    if (!Number.isFinite(seconds)) return;
    uptimeBaseSeconds = seconds;
    uptimeBaseSyncedAt = (payload && payload.syncedAt) || Date.now();
    hasUptime = true;
    renderUptime();
});

socket.on('mheard_update', (payload) => {
    heardPanel.update(payload);
});

let prevMboxUsers = [];
let mboxInitialized = false;

socket.on('mbox_users_update', (payload) => {
    const count = typeof payload === 'number' ? payload : payload?.count || 0;
    const users = payload && Array.isArray(payload.users) ? payload.users : [];
    mboxUsersEl.textContent = users.length > 0
        ? `MBox Users: ${count} (${users.join(', ')})`
        : `MBox Users: ${count}`;
    mboxUsersEl.title = users.length > 0
        ? `Active MBox users: ${users.join(', ')}`
        : 'No active MBox users';

    if (mboxInitialized) {
        alerts.onMboxUsersChange(prevMboxUsers, users);
    }
    prevMboxUsers = users;
    mboxInitialized = true;
});

socket.on('ax25_status_update', (status) => {
    netromPanel.updateAx25Status(status);

    const activeCount = status?.activeCount || 0;
    if (activeCount === 0) {
        ax25StatusEl.textContent = 'AX.25: idle';
        ax25StatusEl.classList.remove('metric-warn');
    } else if (activeCount === 1) {
        const s = status.sessions[0];
        ax25StatusEl.textContent = `AX.25: ${s.src} (${s.version})`;
        ax25StatusEl.classList.remove('metric-warn');
    } else {
        ax25StatusEl.textContent = `AX.25 Links: ${activeCount}`;
        ax25StatusEl.classList.remove('metric-warn');
    }
});

socket.on('netrom_update', (nodes) => {
    netromPanel.updateNetrom(nodes);
});

socket.on('forwarding_update', (partners) => {
    bbsPanel.updateForwarding(partners);
});

socket.on('spool_update', (spool) => {
    bbsPanel.updateSpool(spool);
    if (!spool) return;

    const showBadge = spool.mqueueCount > 0 || spool.holdHasMessages;
    spoolBadgeEl.classList.toggle('badge-hidden', !showBadge);
    if (spool.holdHasMessages) {
        const holdLabel = spool.holdCount > 0 ? `HOLD: ${spool.holdCount}` : 'HOLD!';
        spoolBadgeEl.textContent = spool.mqueueCount > 0
            ? `${holdLabel} (Q:${spool.mqueueCount})`
            : holdLabel;
        spoolBadgeEl.classList.add('metric-danger');
        spoolBadgeEl.classList.remove('metric-warn');
    } else if (spool.mqueueCount > 0) {
        spoolBadgeEl.textContent = `Queue: ${spool.mqueueCount}`;
        spoolBadgeEl.classList.add('metric-warn');
        spoolBadgeEl.classList.remove('metric-danger');
    }
});

socket.on('health_update', (health) => {
    bbsPanel.updateHealth(health);
    if (!health) return;

    if (health.status === 'ok') {
        healthBadgeEl.textContent = 'Health: OK';
        healthBadgeEl.classList.remove('metric-warn', 'metric-danger');
    } else {
        healthBadgeEl.textContent = `Health: ${health.warnings.length} warn`;
        healthBadgeEl.classList.add('metric-warn');
    }
    healthBadgeEl.title =
        health.warnings && health.warnings.length > 0
            ? health.warnings.join(' | ')
            : 'All JNOS log and filesystem checks OK';
});

socket.on('stats_update', (snapshot) => {
    chartsPanel.update(snapshot);
});

// --- Live Streams & Backfills ---
socket.on('log_history', (entries) => {
    consolePanel.setHistory(entries);
});

socket.on('jnos_update', (entry) => {
    consolePanel.append(entry);
    alerts.checkWatchedText('Console', entry?.text);
});

socket.on('trace_history', (entries) => {
    tracePanel.setHistory(entries);
});

socket.on('trace_update', (entry) => {
    tracePanel.append(entry);
    alerts.checkWatchedText('Trace', entry?.text);
});

socket.on('mail_history', (entries) => {
    bbsPanel.setMailHistory(entries);
});

socket.on('mail_update', (entry) => {
    bbsPanel.appendMail(entry);
    alerts.onMailEntry(entry);
    alerts.checkWatchedText('Mail', `${entry?.from} -> ${entry?.to} ${entry?.subject}`);
});

socket.on('jnos_restart', (info) => {
    alerts.onJnosRestart(info);
});
