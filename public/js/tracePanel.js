import { isNearBottom, downloadTextFile } from './formatters.js';

const MAX_BUFFER = 500;
const CTRL_FRAMES = new Set(['SABM', 'SABME', 'DISC', 'UA', 'DM', 'XID', 'SREJ', 'REJ', 'FRMR']);

export function createTracePanel() {
    const container = document.getElementById('trace-log');
    const ifaceSelect = document.getElementById('trace-iface-filter');
    const hideUiCheck = document.getElementById('trace-hide-ui');
    const searchEl = document.getElementById('trace-search');
    const pauseBtn = document.getElementById('trace-pause-btn');
    const exportBtn = document.getElementById('trace-export-btn');
    const clearBtn = document.getElementById('trace-clear-btn');
    const jumpPill = document.getElementById('trace-jump-pill');

    let buffer = [];
    const seenInterfaces = new Set();
    let ifaceFilter = 'all';
    let hideUi = false;
    let searchTerm = '';
    let manuallyPaused = false;
    let autoScrollPaused = false;
    let unseenCount = 0;

    function registerInterface(iface) {
        if (!iface || seenInterfaces.has(iface)) return;
        seenInterfaces.add(iface);
        const opt = document.createElement('option');
        opt.value = iface;
        opt.textContent = iface;
        ifaceSelect.appendChild(opt);
    }

    function matchesFilter(entry) {
        if (ifaceFilter !== 'all' && entry.interface !== ifaceFilter) return false;
        if (hideUi && entry.frameType === 'UI') return false;
        if (searchTerm && !entry.text.toLowerCase().includes(searchTerm)) return false;
        return true;
    }

    function getTraceClass(entry) {
        if (entry.kind === 'header') {
            return entry.direction === 'tx' ? 'trace-header-tx' : 'trace-header-rx';
        }
        if (entry.kind === 'ax25') {
            return CTRL_FRAMES.has(entry.frameType) ? 'trace-ax25-ctrl' : 'trace-ax25';
        }
        if (entry.kind === 'netrom') return 'trace-netrom';
        if (entry.kind === 'kiss') return 'trace-kiss';
        return 'trace-payload';
    }

    function createTraceEl(entry) {
        const div = document.createElement('div');
        div.className = `log-entry ${getTraceClass(entry)}`;
        div.textContent = entry.text;
        return div;
    }

    function updatePauseUi() {
        const paused = manuallyPaused || autoScrollPaused;
        pauseBtn.textContent = manuallyPaused ? 'Resume' : 'Pause';
        pauseBtn.classList.toggle('active', manuallyPaused);
        if (paused) {
            jumpPill.textContent = unseenCount > 0
                ? `Paused — ${unseenCount} new frame line${unseenCount === 1 ? '' : 's'} — Jump to Live ↓`
                : 'Paused — Jump to Live ↓';
            jumpPill.classList.remove('hidden');
        } else {
            jumpPill.classList.add('hidden');
            unseenCount = 0;
        }
    }

    function renderAll() {
        const fragment = document.createDocumentFragment();
        for (const entry of buffer) {
            if (matchesFilter(entry)) {
                fragment.appendChild(createTraceEl(entry));
            }
        }
        container.replaceChildren(fragment);
        if (!manuallyPaused && !autoScrollPaused) {
            container.scrollTop = container.scrollHeight;
        }
    }

    function resumeLive() {
        manuallyPaused = false;
        autoScrollPaused = false;
        unseenCount = 0;
        container.scrollTop = container.scrollHeight;
        updatePauseUi();
    }

    container.addEventListener('scroll', () => {
        if (manuallyPaused) return;
        const atBottom = isNearBottom(container);
        if (!atBottom && !autoScrollPaused) {
            autoScrollPaused = true;
            updatePauseUi();
        } else if (atBottom && autoScrollPaused) {
            autoScrollPaused = false;
            unseenCount = 0;
            updatePauseUi();
        }
    });

    pauseBtn.addEventListener('click', () => {
        if (manuallyPaused) resumeLive();
        else {
            manuallyPaused = true;
            updatePauseUi();
        }
    });

    jumpPill.addEventListener('click', resumeLive);

    clearBtn.addEventListener('click', () => {
        buffer = [];
        unseenCount = 0;
        container.replaceChildren();
        updatePauseUi();
    });

    exportBtn.addEventListener('click', () => {
        const lines = buffer.filter(matchesFilter).map((e) => e.text).join('\n');
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        downloadTextFile(`jnos-trace-${stamp}.txt`, lines + '\n');
    });

    ifaceSelect.addEventListener('change', () => {
        ifaceFilter = ifaceSelect.value || 'all';
        renderAll();
    });

    hideUiCheck.addEventListener('change', () => {
        hideUi = hideUiCheck.checked;
        renderAll();
    });

    let searchTimer = null;
    searchEl.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            searchTerm = searchEl.value.trim().toLowerCase();
            renderAll();
        }, 120);
    });

    return {
        setHistory(entries) {
            buffer = Array.isArray(entries) ? entries.slice(-MAX_BUFFER) : [];
            for (const entry of buffer) {
                registerInterface(entry.interface);
            }
            renderAll();
        },
        append(entry) {
            if (!entry) return;
            registerInterface(entry.interface);
            buffer.push(entry);
            if (buffer.length > MAX_BUFFER) buffer.shift();

            if (!matchesFilter(entry)) return;

            const paused = manuallyPaused || autoScrollPaused;
            container.appendChild(createTraceEl(entry));
            while (container.children.length > MAX_BUFFER) {
                container.removeChild(container.firstChild);
            }
            if (paused) {
                unseenCount += 1;
                updatePauseUi();
            } else {
                container.scrollTop = container.scrollHeight;
            }
        }
    };
}
