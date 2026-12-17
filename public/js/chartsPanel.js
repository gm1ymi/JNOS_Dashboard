import { formatNumber } from './formatters.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function createSparklineSvg(buckets) {
    const width = 200;
    const height = 44;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('class', 'spark-svg');
    svg.setAttribute('preserveAspectRatio', 'none');

    const values = buckets.map((b) => Number(b.delta) || 0);
    const maxVal = Math.max(1, ...values);

    // Baseline
    const baseline = document.createElementNS(SVG_NS, 'line');
    baseline.setAttribute('x1', '0');
    baseline.setAttribute('y1', String(height - 2));
    baseline.setAttribute('x2', String(width));
    baseline.setAttribute('y2', String(height - 2));
    baseline.setAttribute('stroke', 'currentColor');
    baseline.setAttribute('stroke-opacity', '0.25');
    baseline.setAttribute('stroke-width', '1');
    svg.appendChild(baseline);

    if (values.length === 1) {
        const dot = document.createElementNS(SVG_NS, 'circle');
        dot.setAttribute('cx', String(width - 4));
        dot.setAttribute('cy', String(values[0] > 0 ? 6 : height - 4));
        dot.setAttribute('r', '2.5');
        dot.setAttribute('fill', 'currentColor');
        svg.appendChild(dot);
        return svg;
    }

    const stepX = width / Math.max(1, values.length - 1);
    const points = values.map((v, i) => {
        const x = (i * stepX).toFixed(1);
        const y = (height - 4 - (v / maxVal) * (height - 8)).toFixed(1);
        return `${x},${y}`;
    });

    const area = document.createElementNS(SVG_NS, 'polygon');
    area.setAttribute('points', `0,${height - 2} ${points.join(' ')} ${width},${height - 2}`);
    area.setAttribute('fill', 'currentColor');
    area.setAttribute('fill-opacity', '0.16');
    svg.appendChild(area);

    const polyline = document.createElementNS(SVG_NS, 'polyline');
    polyline.setAttribute('fill', 'none');
    polyline.setAttribute('stroke', 'currentColor');
    polyline.setAttribute('stroke-width', '1.6');
    polyline.setAttribute('points', points.join(' '));
    svg.appendChild(polyline);

    return svg;
}

export function createChartsPanel() {
    const cardsEl = document.getElementById('today-stats-cards');
    const sparklinesEl = document.getElementById('port-sparklines');
    const dailyChartEl = document.getElementById('daily-bar-chart');

    let metricLabel = 'Bytes';

    function renderTodayCards(today) {
        if (!today) return;
        const items = [
            ['Stations Heard', today.uniqueStationsCount || 0],
            ['Mail Delivered', today.mailDelivered || 0],
            ['Mail Queued', today.mailQueued || 0],
            ['Mail Held', today.mailHeld || 0],
            ['MBox Logins', today.mboxLogins || 0],
            ['AX.25 v2.0 / v2.2', `${today.ax25V20Connects || 0} / ${today.ax25V22Connects || 0}`]
        ];

        const frag = document.createDocumentFragment();
        for (const [label, value] of items) {
            const card = document.createElement('div');
            card.className = 'stat-card';

            const l = document.createElement('div');
            l.className = 'stat-card-label';
            l.textContent = label;

            const v = document.createElement('div');
            v.className = 'stat-card-value';
            v.textContent = typeof value === 'number' ? formatNumber(value) : String(value);

            card.append(l, v);
            frag.appendChild(card);
        }
        cardsEl.replaceChildren(frag);
    }

    function renderSparklines(interfaces) {
        const names = Object.keys(interfaces || {}).sort();
        if (names.length === 0) {
            sparklinesEl.innerHTML = '<div class="muted">Collecting AxHeardFile deltas...</div>';
            return;
        }

        const frag = document.createDocumentFragment();
        for (const iface of names) {
            const buckets = interfaces[iface] || [];
            const total24h = buckets.reduce((sum, b) => sum + (Number(b.delta) || 0), 0);
            const latest = buckets.length ? Number(buckets[buckets.length - 1].delta) || 0 : 0;

            const card = document.createElement('div');
            card.className = 'spark-card';

            const header = document.createElement('div');
            header.className = 'spark-header';
            const left = document.createElement('strong');
            left.textContent = iface;
            const right = document.createElement('span');
            right.className = 'muted';
            right.textContent = `24h: ${formatNumber(total24h)} ${metricLabel.toLowerCase()} (last 5m: ${formatNumber(latest)})`;
            header.append(left, right);

            card.append(header, createSparklineSvg(buckets));
            frag.appendChild(card);
        }

        sparklinesEl.replaceChildren(frag);
    }

    function renderDailyTable(dailyList) {
        if (!Array.isArray(dailyList) || dailyList.length === 0) {
            dailyChartEl.innerHTML = '<div class="muted">No daily history recorded yet.</div>';
            return;
        }

        const table = document.createElement('table');
        table.className = 'data-table';
        const thead = document.createElement('thead');
        thead.innerHTML =
            '<tr><th>Date</th><th>Stations</th><th>Delivered</th><th>Queued</th><th>Held</th><th>MBox</th><th>AX.25</th></tr>';

        const tbody = document.createElement('tbody');
        for (let i = dailyList.length - 1; i >= 0; i--) {
            const d = dailyList[i];
            const tr = document.createElement('tr');
            const cols = [
                d.date,
                formatNumber(d.uniqueStationsCount || 0),
                formatNumber(d.mailDelivered || 0),
                formatNumber(d.mailQueued || 0),
                formatNumber(d.mailHeld || 0),
                `${d.mboxLogins || 0} (pk ${d.peakMboxUsers || 0})`,
                `${d.ax25V20Connects || 0} / ${d.ax25V22Connects || 0}`
            ];
            for (const c of cols) {
                const td = document.createElement('td');
                td.textContent = c;
                tr.appendChild(td);
            }
            tbody.appendChild(tr);
        }

        table.append(thead, tbody);
        dailyChartEl.replaceChildren(table);
    }

    return {
        setMetricLabel(label) {
            if (label) metricLabel = label;
        },
        update(snapshot) {
            if (!snapshot) return;
            renderTodayCards(snapshot.today);
            renderSparklines(snapshot.interfaces);
            renderDailyTable(snapshot.daily);
        }
    };
}
