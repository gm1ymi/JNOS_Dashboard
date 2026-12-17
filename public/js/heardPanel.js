import { formatElapsed, formatNumber, qrzUrl } from './formatters.js';

export function createHeardPanel() {
    const tbody = document.getElementById('mheard-body');
    const chipsEl = document.getElementById('mheard-iface-chips');
    const searchEl = document.getElementById('mheard-search');
    const metricHeader = document.getElementById('mheard-metric-header');
    const sortHeaders = document.querySelectorAll('#tab-jheard th.sortable');

    let entries = [];
    let syncedAt = Date.now();
    let ifaceFilter = 'all';
    let searchTerm = '';
    let sortKey = 'ageSeconds';
    let sortDir = 1; // 1 = asc, -1 = desc

    function updateInterfaceChips() {
        const ifaces = Array.from(new Set(entries.map((e) => e.interface).filter(Boolean))).sort();
        const frag = document.createDocumentFragment();

        const allBtn = document.createElement('button');
        allBtn.type = 'button';
        allBtn.className = `chip ${ifaceFilter === 'all' ? 'active' : ''}`;
        allBtn.dataset.iface = 'all';
        allBtn.textContent = 'All Ports';
        frag.appendChild(allBtn);

        for (const iface of ifaces) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `chip ${ifaceFilter === iface ? 'active' : ''}`;
            btn.dataset.iface = iface;
            btn.textContent = iface;
            frag.appendChild(btn);
        }

        chipsEl.replaceChildren(frag);
    }

    function updateSortIndicators() {
        sortHeaders.forEach((th) => {
            const ind = th.querySelector('.sort-ind');
            const active = th.dataset.sort === sortKey;
            th.classList.toggle('active-sort', active);
            if (ind) ind.textContent = active ? (sortDir === 1 ? '▲' : '▼') : '';
        });
    }

    function getDisplayAge(item) {
        const elapsedSinceSync = Math.max(0, Math.floor((Date.now() - syncedAt) / 1000));
        return (Number(item.ageSeconds) || 0) + elapsedSinceSync;
    }

    function render() {
        const filtered = entries.filter((item) => {
            if (ifaceFilter !== 'all' && item.interface !== ifaceFilter) return false;
            if (searchTerm && !item.callsign.toLowerCase().includes(searchTerm)) return false;
            return true;
        });

        filtered.sort((a, b) => {
            if (sortKey === 'ageSeconds') {
                return (a.ageSeconds - b.ageSeconds) * sortDir;
            }
            if (sortKey === 'bytes') {
                return ((a.bytes || 0) - (b.bytes || 0)) * sortDir;
            }
            return String(a[sortKey] || '').localeCompare(String(b[sortKey] || '')) * sortDir;
        });

        const frag = document.createDocumentFragment();
        if (filtered.length === 0) {
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 4;
            td.className = 'muted';
            td.textContent = entries.length === 0 ? 'No stations heard yet' : 'No matching stations';
            tr.appendChild(td);
            frag.appendChild(tr);
            tbody.replaceChildren(frag);
            return;
        }

        for (const item of filtered) {
            const tr = document.createElement('tr');

            // Callsign with optional external QRZ lookup link
            const tdCall = document.createElement('td');
            const url = qrzUrl(item.callsign);
            if (url) {
                const a = document.createElement('a');
                a.href = url;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.className = 'callsign-link';
                a.textContent = item.callsign;
                a.title = `Look up ${item.callsign} on QRZ`;
                tdCall.appendChild(a);
            } else {
                tdCall.textContent = item.callsign;
            }

            const tdIface = document.createElement('td');
            tdIface.textContent = item.interface;

            const tdTime = document.createElement('td');
            tdTime.className = 'jheard-time-cell';
            tdTime.dataset.baseAge = String(item.ageSeconds || 0);
            tdTime.textContent = formatElapsed(getDisplayAge(item));

            const tdBytes = document.createElement('td');
            tdBytes.textContent = formatNumber(item.bytes ?? item.packets);

            tr.append(tdCall, tdIface, tdTime, tdBytes);
            frag.appendChild(tr);
        }

        tbody.replaceChildren(frag);
    }

    // Tick elapsed timers locally every second without rebuilding the whole table
    setInterval(() => {
        const elapsedSinceSync = Math.max(0, Math.floor((Date.now() - syncedAt) / 1000));
        tbody.querySelectorAll('.jheard-time-cell').forEach((cell) => {
            const base = parseInt(cell.dataset.baseAge, 10) || 0;
            cell.textContent = formatElapsed(base + elapsedSinceSync);
        });
    }, 1000);

    chipsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.chip');
        if (!btn) return;
        ifaceFilter = btn.dataset.iface || 'all';
        updateInterfaceChips();
        render();
    });

    sortHeaders.forEach((th) => {
        th.addEventListener('click', () => {
            const key = th.dataset.sort;
            if (!key) return;
            if (sortKey === key) sortDir *= -1;
            else {
                sortKey = key;
                sortDir = key === 'bytes' ? -1 : 1;
            }
            updateSortIndicators();
            render();
        });
    });

    let searchTimer = null;
    searchEl.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            searchTerm = searchEl.value.trim().toLowerCase();
            render();
        }, 120);
    });

    updateSortIndicators();

    return {
        setMetricLabel(label) {
            if (label) metricHeader.textContent = label;
        },
        update(payload) {
            if (Array.isArray(payload)) {
                entries = payload;
                syncedAt = Date.now();
            } else if (payload && Array.isArray(payload.entries)) {
                entries = payload.entries;
                syncedAt = payload.syncedAt || Date.now();
            }
            updateInterfaceChips();
            render();
        }
    };
}
