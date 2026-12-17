import { formatShortDuration } from './formatters.js';

export function createNetromPanel() {
    const linksBody = document.getElementById('ax25-links-body');
    const linksCountPill = document.getElementById('links-count-pill');
    const netromBody = document.getElementById('netrom-body');
    const netromCount = document.getElementById('netrom-count');

    let currentSessions = [];

    function renderLinks() {
        linksCountPill.textContent = String(currentSessions.length);
        const frag = document.createDocumentFragment();

        if (currentSessions.length === 0) {
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 6;
            td.className = 'muted';
            td.textContent = 'No active AX.25 connected-mode links';
            tr.appendChild(td);
            frag.appendChild(tr);
            linksBody.replaceChildren(frag);
            return;
        }

        const now = Date.now();
        for (const s of currentSessions) {
            const tr = document.createElement('tr');

            const tdLink = document.createElement('td');
            tdLink.textContent = `${s.src} → ${s.dst}`;

            const tdPort = document.createElement('td');
            tdPort.textContent = s.interface || '--';

            const tdVer = document.createElement('td');
            tdVer.textContent = s.version || '--';

            const tdState = document.createElement('td');
            const pill = document.createElement('span');
            pill.className = `status-pill status-${s.state || 'connected'}`;
            pill.textContent = s.state || 'connected';
            tdState.appendChild(pill);

            const tdFrames = document.createElement('td');
            tdFrames.textContent = String(s.frames || 1);

            const tdIdle = document.createElement('td');
            const idleSec = Math.max(0, Math.floor((now - (s.lastActivityAt || now)) / 1000));
            tdIdle.textContent = formatShortDuration(idleSec);

            tr.append(tdLink, tdPort, tdVer, tdState, tdFrames, tdIdle);
            frag.appendChild(tr);
        }

        linksBody.replaceChildren(frag);
    }

    // Refresh idle timers every 5 seconds while links are active
    setInterval(() => {
        if (currentSessions.length > 0) renderLinks();
    }, 5000);

    function updateNetrom(nodes) {
        const list = Array.isArray(nodes) ? nodes : [];
        netromCount.textContent = `(${list.length})`;

        const frag = document.createDocumentFragment();
        if (list.length === 0) {
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 6;
            td.className = 'muted';
            td.textContent = 'Waiting for NET/ROM broadcasts or node dump...';
            tr.appendChild(td);
            frag.appendChild(tr);
            netromBody.replaceChildren(frag);
            return;
        }

        for (const n of list) {
            const tr = document.createElement('tr');

            const tdAlias = document.createElement('td');
            tdAlias.textContent = n.alias || '--';

            const tdCall = document.createElement('td');
            tdCall.textContent = n.callsign || '--';

            const tdQual = document.createElement('td');
            tdQual.textContent = n.quality !== null && n.quality !== undefined ? String(n.quality) : '--';

            const tdNbr = document.createElement('td');
            tdNbr.textContent = n.neighbor || '--';

            const tdPort = document.createElement('td');
            tdPort.textContent = n.interface || '--';

            const tdSrc = document.createElement('td');
            tdSrc.className = 'muted';
            tdSrc.textContent = n.source || 'trace';

            tr.append(tdAlias, tdCall, tdQual, tdNbr, tdPort, tdSrc);
            frag.appendChild(tr);
        }

        netromBody.replaceChildren(frag);
    }

    return {
        updateAx25Status(status) {
            currentSessions = status && Array.isArray(status.sessions) ? status.sessions : [];
            renderLinks();
        },
        updateNetrom
    };
}
