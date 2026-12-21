import { isNearBottom, formatBytes } from './formatters.js';

const MAX_BUFFER = 500;

export function createConsolePanel() {
    const container = document.getElementById('console-log');
    const chipsEl = document.getElementById('console-category-chips');
    const searchEl = document.getElementById('console-search');
    const pauseBtn = document.getElementById('console-pause-btn');
    const clearBtn = document.getElementById('console-clear-btn');
    const jumpPill = document.getElementById('console-jump-pill');

    // History modal elements
    const historyBtn = document.getElementById('console-history-btn');
    const historyModal = document.getElementById('history-modal');
    const historyCloseBtn = document.getElementById('history-close-btn');
    const historyFileSelect = document.getElementById('history-file-select');
    const historyCatSelect = document.getElementById('history-category-select');
    const historySearchInput = document.getElementById('history-search-input');
    const historyLoadBtn = document.getElementById('history-load-btn');
    const historyMeta = document.getElementById('history-meta');
    const historyOutput = document.getElementById('history-output');

    let buffer = [];
    let activeCategory = 'all';
    let searchTerm = '';
    let manuallyPaused = false;
    let autoScrollPaused = false;
    let unseenCount = 0;

    function matchesFilter(entry) {
        if (activeCategory !== 'all' && entry.category !== activeCategory) return false;
        if (searchTerm && !entry.text.toLowerCase().includes(searchTerm)) return false;
        return true;
    }

    function createEntryEl(entry) {
        const div = document.createElement('div');
        div.className = `log-entry log-${entry.category || 'system'}`;
        div.textContent = entry.text;
        return div;
    }

    function updatePauseUi() {
        const paused = manuallyPaused || autoScrollPaused;
        pauseBtn.textContent = manuallyPaused ? 'Resume' : 'Pause';
        pauseBtn.classList.toggle('active', manuallyPaused);
        if (paused) {
            jumpPill.textContent = unseenCount > 0
                ? `Paused — ${unseenCount} new line${unseenCount === 1 ? '' : 's'} — Jump to Live ↓`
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
                fragment.appendChild(createEntryEl(entry));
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
        if (manuallyPaused) {
            resumeLive();
        } else {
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

    chipsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.chip');
        if (!btn) return;
        activeCategory = btn.dataset.category || 'all';
        chipsEl.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === btn));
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

    // --- Historical Daily Log Viewer ---
    async function loadHistoryFileList() {
        historyMeta.textContent = 'Loading available daily logs...';
        historyOutput.replaceChildren();
        try {
            const res = await fetch('/api/logs');
            if (res.status === 401) {
                window.location.assign('/login');
                return;
            }
            const data = await res.json();
            historyFileSelect.replaceChildren();
            if (!data.files || data.files.length === 0) {
                const opt = document.createElement('option');
                opt.value = '';
                opt.textContent = 'No daily logs found';
                historyFileSelect.appendChild(opt);
                historyMeta.textContent = 'No JNOS daily log files found in LOG_DIR.';
                return;
            }
            for (const f of data.files) {
                const opt = document.createElement('option');
                opt.value = f.filename;
                opt.textContent = `${f.filename} (${formatBytes(f.sizeBytes)})`;
                historyFileSelect.appendChild(opt);
            }
            await loadSelectedHistoryFile();
        } catch {
            historyMeta.textContent = 'Failed to fetch daily log list.';
        }
    }

    let historyRenderToken = 0;

    async function loadSelectedHistoryFile() {
        const filename = historyFileSelect.value;
        if (!filename) return;
        const cat = historyCatSelect.value || 'all';
        const q = historySearchInput.value.trim();
        const renderToken = ++historyRenderToken;

        historyMeta.textContent = `Loading ${filename}...`;
        try {
            const params = new URLSearchParams({ category: cat, limit: 'all' });
            if (q) params.set('q', q);
            const res = await fetch(`/api/logs/${encodeURIComponent(filename)}?${params.toString()}`);
            if (renderToken !== historyRenderToken) return;
            if (res.status === 401) {
                window.location.assign('/login');
                return;
            }
            const data = await res.json();
            if (renderToken !== historyRenderToken) return;
            if (!res.ok) {
                historyMeta.textContent = data.error || 'Unable to load log file.';
                return;
            }

            const entries = data.entries || [];
            historyOutput.replaceChildren();

            const CHUNK_SIZE = 2000;
            if (entries.length <= CHUNK_SIZE) {
                const frag = document.createDocumentFragment();
                for (const entry of entries) {
                    frag.appendChild(createEntryEl(entry));
                }
                historyOutput.appendChild(frag);
                historyMeta.textContent = `Showing ${entries.length} of ${data.total} matching lines in ${data.filename}`;
                historyOutput.scrollTop = historyOutput.scrollHeight;
                return;
            }

            // Render large logs in non-blocking chunks so the browser stays responsive
            let idx = 0;
            function appendNextChunk() {
                if (renderToken !== historyRenderToken) return;
                const end = Math.min(idx + CHUNK_SIZE, entries.length);
                const frag = document.createDocumentFragment();
                for (; idx < end; idx++) {
                    frag.appendChild(createEntryEl(entries[idx]));
                }
                historyOutput.appendChild(frag);

                if (idx < entries.length) {
                    historyMeta.textContent = `Rendering ${idx.toLocaleString()} of ${data.total.toLocaleString()} lines in ${data.filename}...`;
                    window.requestAnimationFrame(appendNextChunk);
                } else {
                    historyMeta.textContent = `Showing all ${entries.length.toLocaleString()} matching lines in ${data.filename}`;
                    historyOutput.scrollTop = historyOutput.scrollHeight;
                }
            }
            appendNextChunk();
        } catch {
            if (renderToken === historyRenderToken) {
                historyMeta.textContent = 'Network error loading log file.';
            }
        }
    }

    historyBtn.addEventListener('click', () => {
        historyModal.classList.remove('hidden');
        loadHistoryFileList();
    });
    historyCloseBtn.addEventListener('click', () => historyModal.classList.add('hidden'));
    historyModal.addEventListener('click', (e) => {
        if (e.target === historyModal) historyModal.classList.add('hidden');
    });
    historyLoadBtn.addEventListener('click', loadSelectedHistoryFile);
    historyFileSelect.addEventListener('change', loadSelectedHistoryFile);
    historyCatSelect.addEventListener('change', loadSelectedHistoryFile);
    historySearchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') loadSelectedHistoryFile();
    });

    return {
        closeModal() {
            historyModal.classList.add('hidden');
        },
        setHistory(entries) {
            buffer = Array.isArray(entries) ? entries.slice(-MAX_BUFFER) : [];
            renderAll();
        },
        append(entry) {
            if (!entry) return;
            buffer.push(entry);
            if (buffer.length > MAX_BUFFER) buffer.shift();

            if (!matchesFilter(entry)) return;

            const paused = manuallyPaused || autoScrollPaused;
            if (paused) {
                container.appendChild(createEntryEl(entry));
                while (container.children.length > MAX_BUFFER) {
                    container.removeChild(container.firstChild);
                }
                unseenCount += 1;
                updatePauseUi();
                return;
            }

            container.appendChild(createEntryEl(entry));
            while (container.children.length > MAX_BUFFER) {
                container.removeChild(container.firstChild);
            }
            container.scrollTop = container.scrollHeight;
        }
    };
}
