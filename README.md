# JNOS 2.0 Web Dashboard

A **strictly read-only**, real-time web console for [JNOS 2.0](https://www.langelaar.net/) packet radio systems. Tails your JNOS logs, spool metadata, and heard files and streams live updates over WebSockets—with zero frontend build step and minimal dependencies.

## Features

- **System Console** — live tail of daily rotated JNOS logs (`DDMonYY`) with midnight rollover, category filters (`Sys`, `BBS`, `AX.25`, `TCP`), live search, smart auto-scroll + Pause/Resume, and a **Historical Log Viewer** for browsing previous days.
- **AX.25 Trace** — live tail of `trace.log` with TX/RX and control-frame syntax highlighting (`SABM`/`SABME`/`UA`/`DISC`/`DM`/`XID`/`SREJ`/`NET/ROM`), per-port filter, `Hide UI` toggle, Pause/Resume, and one-click `.txt` export.
- **Multi-Link AX.25 & NET/ROM Monitor** — tracks multiple simultaneous AX.25 v2.0 (`SABM`) and v2.2 (`SABME`, `XID`, `SREJ`) sessions independently (a `DISC` on one link no longer clears others), plus bounded/expiring passive NET/ROM routing broadcast capture and optional full NET/ROM node dump loading.
- **Sortable & Filterable JHeard List** — live 1-second local elapsed timers (`DD:HH:MM:SS`), port filter chips, column sorting, callsign search, and external QRZ lookup links.
- **BBS / Mailbox, Held Mail, Forwarding & Spool Monitor** — parsed `queue`/`deliver` events from `mail.log` (highlighting `HOLD` deliveries), a dedicated **Held** tab showing message count and `Date`/`From`/`To`/`Subject` headers from `/jnos/spool/mail/hold.txt` (stops at the first blank line so bodies are never displayed; configurable via `EXPOSE_HOLD_HEADERS`), live **Forwarding Partner** status table parsed from daily logs, and read-only `/jnos/spool/mqueue` job count monitoring.
- **24h Traffic Sparklines & Daily Rollups** — per-interface 5-minute traffic delta sparklines computed from `AxHeardFile` (resilient to JNOS counter resets) plus daily counters for mail, MBox logins, unique stations, and AX.25 connects.
- **Ops Health & Watchdog** — live `/jnos` disk usage bar, `trace.log`/`mail.log` file size warnings, `AxHeardFile` staleness watchdog, and a `GET /api/health` endpoint for external monitors.
- **Authentication (Login)** — built-in CRT `/login` page with salted `scrypt` password hashing (`npm run hash-password`), `HttpOnly` server-side session cookies, brute-force lockout, and a **Logout** button—protecting HTML, all `/api/*` endpoints (including `/api/health`), and Socket.IO WebSockets.
- **CRT Themes, Maximize & Opt-In Alerts** — switch between Phosphor Green, Amber CRT, and Modern Dark; maximize any panel (`Esc` to restore); responsive mobile layout; optional local browser sound/desktop alerts for watched callsigns, MBox logins, held mail, or JNOS restarts.

## Requirements

- Linux server (tested on Debian / Raspberry Pi OS) running JNOS 2.0
- [Node.js](https://nodejs.org/) **22.x LTS or newer** *(Node 20 reached EOL in April 2026)*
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

### 2. Configure paths, timezone & network binding

By default the dashboard reads standard `/jnos/...` paths and binds to `0.0.0.0:3000`. To customize paths, port, bind address, timezone, or privacy options without modifying tracked files, copy `.env.example` to `.env` (or `config.example.json` to `config.json`):

```bash
cp .env.example .env
nano .env
```

Key options:
- `HOST` / `PORT` — bind address and listen port (default `0.0.0.0` / `3000`). Set `HOST` to your `44.x.x.x` AMPRNet IP or `127.0.0.1` (behind a reverse proxy) if you want to restrict which interfaces can reach the dashboard.
- `STATION_CALLSIGN` — optional callsign shown in the header/title (e.g., `K1YMI`)
- `LOG_TZ` — timezone used to resolve JNOS daily log filenames (`DDMonYY`) and daily rollups (`local`, `utc`, or an IANA zone like `America/New_York`). Make sure this matches the timezone JNOS runs in (especially inside Docker, which defaults to UTC).
- `LOG_DIR`, `HEARD_FILE_PATH`, `MAIL_LOG_PATH`, `TRACE_LOG_PATH`, `MQUEUE_DIR`, `MAIL_SPOOL_DIR`
- `NETROM_FILE_PATH` — optional path to a periodically dumped NET/ROM nodes file
- `STATS_DATA_PATH` — optional JSON path (e.g., `./data/stats.json`) to persist rolling traffic stats across restarts
- `EXPOSE_HOLD_HEADERS` — `true` (default) displays `#/Date/From/To/Subject` headers from `hold.txt`; set `false` for count/size only
- `REDACT_IPS=true` — optional privacy setting to mask IPv4 addresses in served console logs
- `TRUST_PROXY` — when behind nginx/Caddy, prefer `loopback` or a hop count (e.g., `1`) over `true` so client IPs used for API rate limiting cannot be spoofed
- `ALLOWED_ORIGINS` — optional comma-separated extra WebSocket origins if accessed through a custom reverse-proxy hostname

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

Run the automated unit & API security test suite (uses Node's built-in `node:test`):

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

## Authentication (Login Protection)

To protect the entire dashboard (HTML, `/api/*` including `/api/health`, and WebSocket streams) behind the built-in CRT login page:

1. Generate a salted `scrypt` password hash on the server:
   ```bash
   cd /opt/jnos-dashboard
   npm run hash-password
   ```
2. Add the printed lines to your `.env` file (and restrict permissions to `chmod 600 .env`):
   ```env
   AUTH_ENABLED=true
   AUTH_USERNAME=sysop
   AUTH_PASSWORD_HASH=scrypt$...
   AUTH_SESSION_HOURS=24
   ```
3. Restart the service (`sudo systemctl restart jnos_dashboard`).

- Setting `AUTH_ENABLED=true` fails closed (`503`) if credentials are missing so the dashboard is never silently exposed.
- After 5 failed login attempts from an IP within 15 minutes, `/login` temporarily locks out that IP (`429`).
- `AUTH_COOKIE_SECURE=auto` (default) works over plain HTTP on a local/44net network and automatically adds the `Secure` cookie flag when served over HTTPS (or behind a trusted HTTPS reverse proxy).

## Security & Network Exposure Notes

The dashboard has **no write endpoints and no built-in TLS**. When login is disabled, be aware of what it displays to anyone who can reach its port:

- Live `trace.log` lines (including packet payloads if JNOS `trace` is configured with data bitmasks like `0111`)
- Daily console log lines (including peer IP addresses unless `REDACT_IPS=true`)
- Held-mail headers (`Date`/`From`/`To`/`Subject` when `EXPOSE_HOLD_HEADERS=true`)

For deployments intended only for AMPRNet (`44.0.0.0/8`), a LAN, or behind HTTPS:
- Set `HOST=<your-44net-ip>` or `HOST=127.0.0.1` (behind nginx/Caddy TLS) in `.env`.
- Restrict port `3000` with firewall rules (`ufw`/`nftables`) to your intended network range.
- Built-in safeguards include read-only `405` enforcement, per-IP API rate limiting (`API_RATE_LIMIT_PER_MIN`), `/api/logs` file-size cap (`MAX_LOG_API_MB`), same-origin WebSocket checks, `maxHttpBufferSize` limits, `X-Robots-Tag: noindex`, and strict CSP (`connect-src 'self'`).

## Read-Only API Endpoints

All endpoints strictly accept `GET` / `HEAD` only (other HTTP methods return `405 Method Not Allowed`):

- `GET /api/health` — dashboard & JNOS watchdog status, log file sizes, `/jnos` disk free space
- `GET /api/stats` — 24h per-interface 5-minute buckets and daily summary rollups
- `GET /api/logs` — lists available valid `DDMonYY` daily log files in `LOG_DIR`
- `GET /api/logs/:filename?category=&q=&limit=500&offset=0` — reads a validated `DDMonYY` daily log file (cached by `mtime`+size)

## Deployment

### systemd (recommended)

A hardened read-only unit template is provided at `deploy/jnos-dashboard.service`:

```bash
sudo cp deploy/jnos-dashboard.service /etc/systemd/system/jnos_dashboard.service
sudo nano /etc/systemd/system/jnos_dashboard.service  # adjust User and WorkingDirectory
sudo systemctl daemon-reload
sudo systemctl enable --now jnos_dashboard
```

### Docker (read-only `/jnos` mount)

Set `TZ` (and/or `LOG_TZ`) to match your JNOS host timezone, and bind to loopback or a specific host interface IP:

```bash
docker build -f deploy/Dockerfile -t jnos-dashboard .
docker run -d --name jnos-dashboard \
  -p 127.0.0.1:3000:3000 \
  -v /jnos:/jnos:ro \
  -e TZ=America/New_York \
  -e STATION_CALLSIGN=K1YMI \
  jnos-dashboard
```

## Controlling log file growth

Unlike JNOS daily console logs, `mail.log` and `trace.log` are append-only. The Health tab monitors their sizes against `LOG_SIZE_WARN_MB` (default 50 MB). A `logrotate` template is provided at `deploy/jnos-dashboard.logrotate`:

```bash
sudo cp deploy/jnos-dashboard.logrotate /etc/logrotate.d/jnos-dashboard
```

It rotates and compresses both files weekly using `copytruncate` while retaining 4 weeks of archives. *(Verify how your JNOS build opens `mail.log`/`trace.log` — if opened without `O_APPEND`, truncating an open file descriptor in place can leave leading NUL padding until JNOS reopens it.)*
