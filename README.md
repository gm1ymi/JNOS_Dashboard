# JNOS 2.0 Web Dashboard

> Vibe coded by K1YMI.

A **strictly read-only**, real-time web console for [JNOS 2.0](https://www.langelaar.net/) packet radio systems. Tails your JNOS logs, spool metadata, and heard files and streams live updates over WebSockets—safe to expose publicly on the web or AMPRNet, with zero frontend build step and minimal dependencies.

## Features

- **System Console** — live tail of daily rotated JNOS logs (`DDMonYY`) with midnight rollover, category filters (`Sys`, `BBS`, `AX.25`, `TCP`), live search, smart auto-scroll + Pause/Resume, and a **Historical Log Viewer** for browsing previous days.
- **AX.25 Trace** — live tail of `trace.log` with TX/RX and control-frame syntax highlighting (`SABM`/`SABME`/`UA`/`DISC`/`DM`/`XID`/`SREJ`/`NET/ROM`), per-port filter, `Hide UI` toggle, Pause/Resume, and one-click `.txt` export.
- **Multi-Link AX.25 & NET/ROM Monitor** — tracks multiple simultaneous AX.25 v2.0 (`SABM`) and v2.2 (`SABME`, `XID`, `SREJ`) sessions independently (a `DISC` on one link no longer clears others), plus passive NET/ROM routing broadcast capture and optional full NET/ROM node dump loading.
- **Sortable & Filterable JHeard List** — live 1-second local elapsed timers (`DD:HH:MM:SS`), port filter chips, column sorting, callsign search, and external QRZ lookup links.
- **BBS / Mailbox, Held Mail, Forwarding & Spool Monitor** — parsed `queue`/`deliver` events from `mail.log` (highlighting `HOLD` deliveries), a dedicated **Held** tab showing message count and `Date`/`From`/`To`/`Subject` headers from `/jnos/spool/mail/hold.txt` (never reads message bodies; configurable via `EXPOSE_HOLD_HEADERS`), live **Forwarding Partner** status table parsed from daily logs, and read-only `/jnos/spool/mqueue` job count monitoring.
- **24h Traffic Sparklines & Daily Rollups** — per-interface 5-minute traffic delta sparklines computed from `AxHeardFile` (resilient to JNOS counter resets) plus daily counters for mail, MBox logins, unique stations, and AX.25 connects.
- **Ops Health & Watchdog** — live `/jnos` disk usage bar, `trace.log`/`mail.log` file size warnings, `AxHeardFile` staleness watchdog, and a `GET /api/health` endpoint for external monitors.
- **CRT Themes, Maximize & Opt-In Alerts** — switch between Phosphor Green, Amber CRT, and Modern Dark; maximize any panel (`Esc` to restore); responsive mobile layout; optional local browser sound/desktop alerts for watched callsigns, MBox logins, held mail, or JNOS restarts.

## Requirements

- Linux server (tested on Debian / Raspberry Pi OS) running JNOS 2.0
- [Node.js](https://nodejs.org/) **20.x LTS or newer**
- Read-only filesystem access to your JNOS directories (`/jnos/logs`, `/jnos/AxHeardFile`, `/jnos/spool/mail.log`, `/jnos/trace.log`, `/jnos/spool/mqueue`)

### Runtime dependencies

Only three lightweight npm packages (no bundler, no database server):

| Package | Purpose |
|---|---|
| [`express`](https://www.npmjs.com/package/express) | Serves static files and strictly read-only `/api/*` endpoints |
| [`socket.io`](https://www.npmjs.com/package/socket.io) | Real-time WebSocket streaming and client backfill |
| [`tail`](https://www.npmjs.com/package/tail) | Follows growing/truncated JNOS log files |

## Installation

### 1. Clone and install dependencies

```bash
git clone https://github.com/gm1ymi/JNOS_Dashboard.git
cd JNOS_Dashboard
npm install
```

### 2. Configure paths (optional)

By default the dashboard reads standard `/jnos/...` paths. To customize paths, port, station callsign, or privacy options without modifying tracked files, copy `.env.example` to `.env` (or `config.example.json` to `config.json`):

```bash
cp .env.example .env
nano .env
```

Key options:
- `PORT` / `HOST` — listen port and bind address (default `3000` / `0.0.0.0`)
- `STATION_CALLSIGN` — optional callsign shown in the header/title (e.g., `K1YMI`)
- `LOG_DIR`, `HEARD_FILE_PATH`, `MAIL_LOG_PATH`, `TRACE_LOG_PATH`, `MQUEUE_DIR`, `MAIL_SPOOL_DIR`
- `NETROM_FILE_PATH` — optional path to a periodically dumped NET/ROM nodes file
- `STATS_DATA_PATH` — optional JSON path (e.g., `./data/stats.json`) to persist rolling traffic stats across restarts
- `REDACT_IPS=true` — optional privacy setting to mask IPv4 addresses in served console logs
- `TRUST_PROXY=true` — set when running behind nginx, Caddy, or a reverse proxy

### 3. Enable AX.25 tracing in JNOS `autoexec.nos`

```text
trace axip0 0111 /jnos/trace.log
trace uhf   0111 /jnos/trace.log
trace vhf   0111 /jnos/trace.log
```

To keep `AxHeardFile` fresh (and feed the 24h traffic sparklines), schedule periodic saves in JNOS:

```text
at now+0005 "ax25 heard save+"
```

*(Optional)* If you also want the complete NET/ROM node table beyond passive `trace.log` broadcasts, dump `netrom nodes` periodically and point `NETROM_FILE_PATH` to that file.

### 4. Run & test

Run the automated unit & API security test suite (uses Node 20's built-in `node:test`):

```bash
npm test
```

Try the dashboard locally with simulated JNOS traffic (no live JNOS required):

```bash
npm run sim
```

Start against your live JNOS files:

```bash
npm start
```

## Read-Only API Endpoints

All endpoints strictly accept `GET` / `HEAD` only (other HTTP methods return `405 Method Not Allowed`):

- `GET /api/health` — dashboard & JNOS watchdog status, log file sizes, `/jnos` disk free space
- `GET /api/stats` — 24h per-interface 5-minute buckets and daily summary rollups
- `GET /api/logs` — lists available valid `DDMonYY` daily log files in `LOG_DIR`
- `GET /api/logs/:filename?category=&q=&limit=500&offset=0` — reads a validated `DDMonYY` daily log file

## Deployment

### systemd (recommended)

A hardened read-only unit template is provided at `deploy/jnos-dashboard.service`:

```bash
sudo cp deploy/jnos-dashboard.service /etc/systemd/system/jnos-dashboard.service
sudo nano /etc/systemd/system/jnos-dashboard.service  # adjust User and WorkingDirectory
sudo systemctl daemon-reload
sudo systemctl enable --now jnos-dashboard
```

### Docker (read-only `/jnos` mount)

```bash
docker build -f deploy/Dockerfile -t jnos-dashboard .
docker run -d --name jnos-dashboard \
  -p 3000:3000 \
  -v /jnos:/jnos:ro \
  -e STATION_CALLSIGN=K1YMI \
  jnos-dashboard
```

## Controlling log file growth

Unlike JNOS daily console logs, `mail.log` and `trace.log` are append-only. The Health tab monitors their sizes against `LOG_SIZE_WARN_MB` (default 50 MB). A weekly or daily cron truncation keeps disk usage bounded safely while the dashboard is running:

```cron
0 0 * * 0 /usr/bin/truncate -s 0 /jnos/spool/mail.log /jnos/trace.log
```
