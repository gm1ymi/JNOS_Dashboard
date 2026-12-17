import { truncateSender, formatBytes, formatShortDuration } from './formatters.js';

const MAX_MAIL_ROWS = 300;

export function createBbsPanel() {
    const mailBody = document.getElementById('mail-body');
    const mailScrollContainer = document.getElementById('mail-scroll-container');
    const mailSearch = document.getElementById('mail-search');
    const spoolCountEl = document.getElementById('spool-mqueue-count');
    const spoolHoldEl = document.getElementById('spool-hold-indicator');

    const holdCountPill = document.getElementById('hold-count-pill');
    const heldSummaryText = document.getElementById('held-summary-text');
    const heldSearch = document.getElementById('held-search');
    const heldBody = document.getElementById('held-body');

    const fwdBody = document.getElementById('forwarding-body');
    const fwdCountPill = document.getElementById('fwd-count-pill');
    const healthBody = document.getElementById('health-panel-body');

    let mailBuffer = [];
    let searchTerm = '';
    let heldMessages = [];
    let heldSearchTerm = '';

    function matchesMail(entry) {
        if (!searchTerm) return true;
        const hay = `${entry.type} ${entry.from} ${entry.to} ${entry.subject}`.toLowerCase();
        return hay.includes(searchTerm);
    }

    function createMailRow(entry) {
        const tr = document.createElement('tr');
        if (entry.isHold) tr.className = 'row-hold';

        const tdTime = document.createElement('td');
        tdTime.textContent = entry.timestamp || '';

        const tdType = document.createElement('td');
        if (entry.isHold) {
            const pill = document.createElement('span');
            pill.className = 'status-pill status-hold';
            pill.textContent = `${entry.type} (HOLD)`;
            tdType.appendChild(pill);
        } else {
            tdType.textContent = entry.type || '';
        }

        const tdFrom = document.createElement('td');
        tdFrom.textContent = truncateSender(entry.from);
        tdFrom.title = entry.from || '';

        const tdTo = document.createElement('td');
        tdTo.textContent = entry.to || '';

        const tdSubj = document.createElement('td');
        tdSubj.textContent = entry.subject || '';

        tr.append(tdTime, tdType, tdFrom, tdTo, tdSubj);
        return tr;
    }

    function renderMail() {
        const frag = document.createDocumentFragment();
        const visible = mailBuffer.filter(matchesMail);

        if (visible.length === 0) {
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 5;
            td.className = 'muted';
            td.textContent = mailBuffer.length === 0 ? 'No mailbox activity yet' : 'No matching messages';
            tr.appendChild(td);
            frag.appendChild(tr);
            mailBody.replaceChildren(frag);
            return;
        }

        // Newest at top
        for (let i = visible.length - 1; i >= 0; i--) {
            frag.appendChild(createMailRow(visible[i]));
        }
        mailBody.replaceChildren(frag);
    }

    let searchTimer = null;
    mailSearch.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            searchTerm = mailSearch.value.trim().toLowerCase();
            renderMail();
        }, 120);
    });

    let heldSearchTimer = null;
    heldSearch.addEventListener('input', () => {
        clearTimeout(heldSearchTimer);
        heldSearchTimer = setTimeout(() => {
            heldSearchTerm = heldSearch.value.trim().toLowerCase();
            renderHeld();
        }, 120);
    });

    function renderHeld() {
        const visible = heldMessages.filter((m) => {
            if (!heldSearchTerm) return true;
            const hay = `${m.number} ${m.date} ${m.from} ${m.to} ${m.subject}`.toLowerCase();
            return hay.includes(heldSearchTerm);
        });

        const frag = document.createDocumentFragment();
        if (visible.length === 0) {
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 5;
            td.className = 'muted';
            td.textContent = heldMessages.length === 0 ? 'No held messages' : 'No matching held messages';
            tr.appendChild(td);
            frag.appendChild(tr);
            heldBody.replaceChildren(frag);
            return;
        }

        for (const m of visible) {
            const tr = document.createElement('tr');

            const tdNum = document.createElement('td');
            tdNum.textContent = `#${m.number}`;

            const tdDate = document.createElement('td');
            tdDate.textContent = m.date || '--';

            const tdFrom = document.createElement('td');
            tdFrom.textContent = truncateSender(m.from);
            tdFrom.title = m.from || '';

            const tdTo = document.createElement('td');
            tdTo.textContent = m.to || '--';

            const tdSubj = document.createElement('td');
            tdSubj.textContent = m.subject || '(no subject)';

            tr.append(tdNum, tdDate, tdFrom, tdTo, tdSubj);
            frag.appendChild(tr);
        }

        heldBody.replaceChildren(frag);
    }

    function updateSpool(spool) {
        if (!spool) return;
        const ageText =
            spool.mqueueCount > 0 && spool.mqueueOldestAgeSeconds > 0
                ? ` (oldest ${formatShortDuration(spool.mqueueOldestAgeSeconds)})`
                : '';
        spoolCountEl.textContent = spool.mqueueAvailable
            ? `${spool.mqueueCount}${ageText}`
            : 'N/A';

        const count = Number(spool.holdCount) || 0;
        heldMessages = Array.isArray(spool.holdMessages) ? spool.holdMessages : [];

        holdCountPill.textContent = String(count);
        holdCountPill.classList.toggle('mini-pill-danger', count > 0 || spool.holdHasMessages);

        if (count > 0) {
            const msgLabel = count === 1 ? 'msg' : 'msgs';
            spoolHoldEl.textContent = `HOLD: ${count} ${msgLabel} (${formatBytes(spool.holdFileBytes)})`;
            spoolHoldEl.className = 'hold-alert metric-clickable';
            heldSummaryText.textContent = `${count} held ${count === 1 ? 'message' : 'messages'} in hold.txt (${formatBytes(spool.holdFileBytes)}) — headers only`;
            heldSummaryText.className = 'hold-alert';
        } else if (spool.holdHasMessages) {
            spoolHoldEl.textContent = `HOLD: ${formatBytes(spool.holdFileBytes)}`;
            spoolHoldEl.className = 'hold-alert metric-clickable';
            heldSummaryText.textContent = `Held mail present (${formatBytes(spool.holdFileBytes)})`;
            heldSummaryText.className = 'hold-alert';
        } else {
            spoolHoldEl.textContent = 'Hold: Clear';
            spoolHoldEl.className = 'hold-ok metric-clickable';
            heldSummaryText.textContent = 'No messages currently held in hold.txt';
            heldSummaryText.className = 'muted';
        }

        renderHeld();
    }

    function updateForwarding(partners) {
        const list = Array.isArray(partners) ? partners : [];
        fwdCountPill.textContent = String(list.length);

        const frag = document.createDocumentFragment();
        if (list.length === 0) {
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 6;
            td.className = 'muted';
            td.textContent = 'No forwarding activity observed today';
            tr.appendChild(td);
            frag.appendChild(tr);
            fwdBody.replaceChildren(frag);
            return;
        }

        for (const p of list) {
            const tr = document.createElement('tr');

            const tdPartner = document.createElement('td');
            tdPartner.textContent = p.partner;

            const tdState = document.createElement('td');
            const pill = document.createElement('span');
            pill.className = `status-pill status-${p.state || 'idle'}`;
            pill.textContent = p.state || 'idle';
            if (p.lastDetail) pill.title = p.lastDetail;
            tdState.appendChild(pill);

            const tdKick = document.createElement('td');
            tdKick.textContent = p.lastKick || '--';

            const tdStart = document.createElement('td');
            tdStart.textContent = p.lastStart || '--';

            const tdDone = document.createElement('td');
            tdDone.textContent = p.lastComplete || '--';

            const tdCount = document.createElement('td');
            tdCount.textContent = `${p.sessionsToday || 0} / ${p.failuresToday || 0}`;

            tr.append(tdPartner, tdState, tdKick, tdStart, tdDone, tdCount);
            frag.appendChild(tr);
        }

        fwdBody.replaceChildren(frag);
    }

    function updateHealth(health) {
        if (!health) return;
        const wrap = document.createElement('div');
        wrap.className = 'health-grid';

        // Summary row
        const summary = document.createElement('div');
        const statusPill = document.createElement('span');
        statusPill.className = `status-pill ${health.status === 'ok' ? 'status-ok' : 'status-failed'}`;
        statusPill.textContent = health.status;

        summary.append(
            document.createTextNode('Status: '),
            statusPill,
            document.createTextNode(
                `  |  Dashboard Up: ${formatShortDuration(health.dashboardUptimeSeconds)}  |  Viewers: ${health.connectedClients}`
            )
        );
        wrap.appendChild(summary);

        // Warnings list
        if (health.warnings && health.warnings.length > 0) {
            const ul = document.createElement('ul');
            ul.className = 'warning-list';
            for (const w of health.warnings) {
                const li = document.createElement('li');
                li.textContent = w;
                ul.appendChild(li);
            }
            wrap.appendChild(ul);
        }

        // Disk usage bar
        if (health.disk) {
            const diskBox = document.createElement('div');
            const label = document.createElement('div');
            label.textContent = `/jnos Filesystem: ${health.disk.usedPercent}% used (${formatBytes(health.disk.freeBytes)} free of ${formatBytes(health.disk.totalBytes)})`;
            const progress = document.createElement('progress');
            progress.className = `health-progress ${health.disk.usedPercent >= 90 ? 'danger' : health.disk.usedPercent >= 75 ? 'warn' : ''}`;
            progress.max = 100;
            progress.value = Math.min(100, Math.max(0, health.disk.usedPercent));
            diskBox.append(label, progress);
            wrap.appendChild(diskBox);
        }

        // Monitored files table
        const table = document.createElement('table');
        table.className = 'data-table';
        const thead = document.createElement('thead');
        thead.innerHTML = '<tr><th>File</th><th>Status</th><th>Size</th></tr>';
        const tb = document.createElement('tbody');

        const rows = [
            ['trace.log', health.files?.traceLog],
            ['mail.log', health.files?.mailLog],
            [`Daily (${health.files?.dailyLog?.filename || '--'})`, health.files?.dailyLog],
            ['AxHeardFile', health.files?.heardFile]
        ];

        for (const [name, info] of rows) {
            const tr = document.createElement('tr');
            const tdName = document.createElement('td');
            tdName.textContent = name;

            const tdSt = document.createElement('td');
            if (!info || !info.exists) {
                tdSt.textContent = 'Missing';
                tdSt.className = 'muted';
            } else if (info.warn) {
                tdSt.textContent = `> ${health.logSizeWarnMb} MB`;
                tdSt.className = 'metric-warn';
            } else {
                tdSt.textContent = 'OK';
            }

            const tdSz = document.createElement('td');
            tdSz.textContent = info && info.exists ? formatBytes(info.sizeBytes) : '--';

            tr.append(tdName, tdSt, tdSz);
            tb.appendChild(tr);
        }

        table.append(thead, tb);
        wrap.appendChild(table);

        healthBody.replaceChildren(wrap);
    }

    return {
        setMailHistory(entries) {
            mailBuffer = Array.isArray(entries) ? entries.slice(-MAX_MAIL_ROWS) : [];
            renderMail();
        },
        appendMail(entry) {
            if (!entry) return;
            mailBuffer.push(entry);
            if (mailBuffer.length > MAX_MAIL_ROWS) mailBuffer.shift();
            if (!matchesMail(entry)) return;

            const wasAtTop = mailScrollContainer.scrollTop <= 20;
            // Remove placeholder row if present
            if (mailBody.children.length === 1 && mailBody.firstElementChild.children.length === 1) {
                mailBody.replaceChildren();
            }
            mailBody.insertBefore(createMailRow(entry), mailBody.firstChild);
            while (mailBody.children.length > MAX_MAIL_ROWS) {
                mailBody.removeChild(mailBody.lastChild);
            }
            if (wasAtTop) {
                mailScrollContainer.scrollTop = 0;
            }
        },
        updateSpool,
        updateForwarding,
        updateHealth
    };
}
