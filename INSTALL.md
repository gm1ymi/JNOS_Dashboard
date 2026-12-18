# JNOS 2.0 Web Dashboard — Complete Installation & Configuration Guide

This guide walks through configuring **JNOS 2.0** and deploying **JNOS Dashboard** on a Linux host (Debian, Ubuntu, or Raspberry Pi OS) with hardened read-only permissions, built-in login protection, `systemd`, optional HTTPS reverse proxying, and log rotation.

---

## Table of Contents

1. [How JNOS Dashboard Works (Read-Only Files)](#1-how-jnos-dashboard-works-read-only-files)
2. [Prerequisites & Installing Node.js 22 LTS](#2-prerequisites--installing-nodejs-22-lts)
3. [Configuring JNOS 2.0 (`autoexec.nos`)](#3-configuring-jnos-20-autoexecnos)
4. [Creating a Service User & Read-Only Permissions](#4-creating-a-service-user--read-only-permissions)
5. [Installing JNOS Dashboard in `/opt/jnos-dashboard`](#5-installing-jnos-dashboard-in-optjnos-dashboard)
6. [Configuring `.env` & Enabling Login Protection](#6-configuring-env--enabling-login-protection)
7. [Interactive Smoke Test](#7-interactive-smoke-test)
8. [Setting Up the Hardened `systemd` Service](#8-setting-up-the-hardened-systemd-service)
9. [Firewall & Optional HTTPS Reverse Proxy (nginx / Caddy)](#9-firewall--optional-https-reverse-proxy-nginx--caddy)
10. [Setting Up Log Rotation (`logrotate`)](#10-setting-up-log-rotation-logrotate)
11. [Updating & Maintenance](#11-updating--maintenance)
12. [Troubleshooting](#12-troubleshooting)

---

## 1. How JNOS Dashboard Works (Read-Only Files)

JNOS Dashboard never writes to `/jnos` and never sends commands to JNOS. It strictly reads and tails files JNOS already produces:

| JNOS Path (Default) | Required? | Dashboard Features Powered |
|---|---|---|
| `/jnos/logs/DDMonYY` | Recommended | **System Console** live tail, **Historical Log Viewer**, **MBox Users** (full-day seed), **Forwarding Partners** status |
| `/jnos/AxHeardFile` | Recommended | **JHeard List**, **Uptime** counter, **24h Traffic Sparklines**, **JNOS Restart** detection, **Stale Watchdog** |
| `/jnos/trace.log` | Optional (needs `trace` in `autoexec.nos`) | **AX.25 Trace** pane, **AX.25 v2.0 / v2.2** multi-link tracker (`SABM`/`SABME`/`XID`/`SREJ`), passive **NET/ROM** node capture |
| `/jnos/spool/mail.log` | Recommended | **BBS / Mail** activity feed (`queue`/`deliver`), daily mail stats |
| `/jnos/spool/mqueue/` | Optional | Outbound queue `.wrk` job count & oldest job age *(metadata only — `.txt` bodies are never opened)* |
| `/jnos/spool/mail/hold.txt` | Optional | **Held** mail count and `# / Date / From / To / Subject` header list *(stops at the first blank line — bodies are never displayed)* |
| `NETROM_FILE_PATH` (custom) | Optional | Full **NET/ROM Nodes** table merged with passive trace observations |

> If any optional file does not exist yet when the dashboard starts, it will keep running cleanly and automatically attach as soon as JNOS creates the file.

---

## 2. Prerequisites & Installing Node.js 22 LTS

You need:
- A Linux server (Debian 11/12/13, Ubuntu 22.04/24.04, or Raspberry Pi OS) running **JNOS 2.0**
- **Node.js 22 LTS or newer** *(Node 20 reached EOL in April 2026)*
- `git`

### Install Node.js 22 LTS (Debian / Ubuntu / Raspberry Pi OS)

Most distribution repositories ship outdated Node versions. Install Node 22 LTS from NodeSource:

```bash
sudo apt update
sudo apt install -y ca-certificates curl gnupg git
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

Verify the installed versions:

```bash
node -v    # should print v22.x.x or newer
npm -v
```

---

## 3. Configuring JNOS 2.0 (`autoexec.nos`)

Open your JNOS `autoexec.nos` (commonly `/jnos/autoexec.nos`) and verify or add the directives below so all dashboard panels receive fresh telemetry.

### 3.1 Daily System Console Logging

JNOS writes daily console logs into `/jnos/logs/DDMonYY` (for example, `/jnos/logs/07Aug26`) when logging is enabled:

```text
log on
```

Verify `/jnos/logs/` contains today's file:

```bash
ls -lt /jnos/logs/ | head
```

### 3.2 AX.25 Heard List (`AxHeardFile`)

JNOS maintains its heard list in memory and only writes `/jnos/AxHeardFile` when `ax25 heard save` runs (or on periodic backup if compiled with `#define BACKUP_AXHEARD`). Scheduling a save every 5 minutes keeps the **JHeard List**, **Uptime**, **Stale Watchdog**, and **24h Traffic Sparklines** continuously updated:

```text
ax25 heard on
at now+0005 "ax25 heard save+"
```

*(The trailing `+` in JNOS `at` syntax makes the command repeat automatically at that interval.)*

### 3.3 AX.25 Trace (`trace.log`)

`trace.log` is **not** written by default. Add one `trace` line per interface you want monitored, all pointing to the same file (`/jnos/trace.log`). Replace `axip0`, `axip2`, `uhf`, and `vhf` with your actual `attach` / `ifconfig` interface names:

```text
trace axip0 0111 /jnos/trace.log
trace axip2 0111 /jnos/trace.log
trace uhf   0111 /jnos/trace.log
trace vhf   0111 /jnos/trace.log
```

> **Note on trace bitmasks:**
> - `0111` enables full tracing (headers + payload text), which is commonly used on JNOS systems and allows viewing UI mail beacons and NET/ROM routing broadcasts.
> - Check `trace ?` at the JNOS console to confirm the exact bitmask flags supported by your JNOS 2.0 build (e.g., if you prefer headers-only without packet payload data).
> - `trace.log` feeds the **AX.25 Trace** pane, **AX.25 v2.0 (`SABM`) vs v2.2 (`SABME` / `XID` / `SREJ`)** link tracking, and passive **NET/ROM** discovery.

### 3.4 BBS / Mail Logging & Hold Area

JNOS writes SMTP/BBS `queue` and `deliver` events to `/jnos/spool/mail.log` and stores held messages in `/jnos/spool/mail/hold.txt` automatically when BBS/mail is configured. Confirm those paths exist on your box:

```bash
ls -ld /jnos/spool /jnos/spool/mqueue /jnos/spool/mail
ls -l /jnos/spool/mail.log
```

### 3.5 Optional: Full NET/ROM Nodes Table

Even without extra JNOS config, JNOS Dashboard passively captures `NET/ROM Routing:` broadcasts observed in `/jnos/trace.log`.

If you also want the **complete** NET/ROM nodes table displayed immediately on startup, schedule JNOS (or a cron job) to write the nodes table to a file—for example `/jnos/nrnodes.txt`—and set `NETROM_FILE_PATH=/jnos/nrnodes.txt` in `.env`. Supported formats include standard `ALIAS:CALLSIGN` output from `netrom nodes` as well as tabular `CALLSIGN ALIAS QUALITY NEIGHBOR [INTERFACE]` lines.

### 3.6 Summary `autoexec.nos` Snippet

```text
# --- JNOS Dashboard Telemetry ---
log on
ax25 heard on
at now+0005 "ax25 heard save+"

# Adjust interface names to match your attach/ifconfig configuration
trace axip0 0111 /jnos/trace.log
trace uhf   0111 /jnos/trace.log
trace vhf   0111 /jnos/trace.log
```

Restart JNOS (or execute those commands interactively at the JNOS console) and verify data is flowing:

```bash
ls -lh /jnos/AxHeardFile /jnos/trace.log /jnos/spool/mail.log
tail -n 10 /jnos/trace.log
```

---

## 4. Creating a Service User & Read-Only Permissions

Running the dashboard as a dedicated unprivileged user with **read-only** access to `/jnos` ensures the web process can never modify JNOS files.

### 4.1 Create the service user (optional if reusing an existing non-root user)

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin jnosdash
```

### 4.2 Grant read-only access to `/jnos`

First check ownership and permissions on `/jnos`:

```bash
ls -ld /jnos /jnos/logs /jnos/spool /jnos/spool/mqueue /jnos/spool/mail
```

- **If `/jnos` files are already world-readable (`r--` / `r-x`):** `jnosdash` can already read them.
- **If `/jnos` is restricted to `root` or a `jnos` group:** The cleanest approach is POSIX ACLs, including a **default ACL** (`-d`) so newly rotated midnight logs (`DDMonYY`) and new `.wrk` files automatically inherit read access:

```bash
sudo apt install -y acl
sudo setfacl -m u:jnosdash:rx /jnos /jnos/logs /jnos/spool /jnos/spool/mqueue /jnos/spool/mail
sudo setfacl -m u:jnosdash:r /jnos/AxHeardFile /jnos/trace.log /jnos/spool/mail.log
sudo setfacl -R -m u:jnosdash:rX /jnos/logs /jnos/spool/mqueue /jnos/spool/mail
sudo setfacl -d -m u:jnosdash:rX /jnos/logs /jnos/spool/mqueue /jnos/spool/mail
```

Verify `jnosdash` can read the files (and **cannot** write):

```bash
sudo -u jnosdash head -n 3 /jnos/AxHeardFile
sudo -u jnosdash ls /jnos/logs /jnos/spool/mqueue
```

---

## 5. Installing JNOS Dashboard in `/opt/jnos-dashboard`

Clone the repository into `/opt/jnos-dashboard`, assign ownership, and install the production dependencies (`express`, `socket.io`, `tail`):

```bash
sudo git clone https://github.com/gm1ymi/JNOS_Dashboard.git /opt/jnos-dashboard
sudo chown -R jnosdash:jnosdash /opt/jnos-dashboard
cd /opt/jnos-dashboard
sudo -u jnosdash npm ci --omit=dev
```

Run the built-in test suite to verify everything works cleanly on your server:

```bash
sudo -u jnosdash npm test
```

You should see all tests passing (`fail 0`).

---

## 6. Configuring `.env` & Enabling Login Protection

Copy the example configuration file:

```bash
cd /opt/jnos-dashboard
sudo -u jnosdash cp .env.example .env
```

### 6.1 Generate a Password Hash for Login Protection

Generate a salted `scrypt` password hash (so your plaintext password is never stored on disk):

```bash
npm run hash-password
```

Enter your desired password when prompted. It prints:

```env
AUTH_ENABLED=true
AUTH_USERNAME=sysop
AUTH_PASSWORD_HASH=scrypt$...
```

### 6.2 Edit `/opt/jnos-dashboard/.env`

```bash
sudo -u jnosdash nano /opt/jnos-dashboard/.env
```

Example production `.env`:

```env
PORT=3000
# Bind to 0.0.0.0 (all interfaces), your specific 44.x AMPRNet IP, or 127.0.0.1 behind a reverse proxy
HOST=0.0.0.0
STATION_CALLSIGN=K1YMI

# Match the timezone JNOS uses for daily log filenames (local, utc, or e.g. America/New_York)
LOG_TZ=local

# JNOS paths (adjust only if your JNOS install is not in /jnos)
LOG_DIR=/jnos/logs
HEARD_FILE_PATH=/jnos/AxHeardFile
MAIL_LOG_PATH=/jnos/spool/mail.log
TRACE_LOG_PATH=/jnos/trace.log
MQUEUE_DIR=/jnos/spool/mqueue
MAIL_SPOOL_DIR=/jnos/spool/mail
NETROM_FILE_PATH=

# Optional: persist 24h traffic charts & daily stats across restarts
# (If enabled, also uncomment ReadWritePaths=/opt/jnos-dashboard/data in the systemd unit)
STATS_DATA_PATH=

# Login protection (protects HTML, /api/* including /api/health, and WebSockets)
AUTH_ENABLED=true
AUTH_USERNAME=k1ymi
AUTH_PASSWORD_HASH=scrypt$<paste-generated-hash-here>
AUTH_SESSION_HOURS=24
AUTH_MAX_FAILED_ATTEMPTS=5
# auto = works over plain HTTP and sets Secure flag automatically over HTTPS
AUTH_COOKIE_SECURE=auto

# Privacy & reverse-proxy options
EXPOSE_HOLD_HEADERS=true
REDACT_IPS=false
DISALLOW_ROBOTS=true
# Set to 'loopback' or '1' if behind nginx/Caddy on the same host
TRUST_PROXY=false
```

Lock down `.env` permissions so only the service user can read the password hash:

```bash
sudo chmod 600 /opt/jnos-dashboard/.env
sudo chown jnosdash:jnosdash /opt/jnos-dashboard/.env
```

> **Note:** Setting `AUTH_ENABLED=true` fails closed (`503`) if `AUTH_USERNAME` or `AUTH_PASSWORD_HASH` is missing, preventing accidental unauthenticated exposure.

---

## 7. Interactive Smoke Test

Before enabling `systemd`, test starting the server interactively as `jnosdash`:

```bash
cd /opt/jnos-dashboard
sudo -u jnosdash node server.js
```

Expected output:

```text
JNOS Web Console running on http://0.0.0.0:3000 (read-only, auth=enabled)
```

Open `http://<your-server-ip>:3000` in a browser:
1. Confirm you are redirected to `/login`.
2. Sign in with your configured username and password.
3. Verify **System Console**, **AX.25 Trace**, **JHeard List**, **BBS / Mail**, **Held**, **Forwarding**, **Links & NET/ROM**, **Traffic & Stats**, and **Health** populate without errors.
4. Click **Logout** in the header and confirm you are signed out immediately.

Press `Ctrl+C` to stop the manual test.

---

## 8. Setting Up the Hardened `systemd` Service

Copy the included hardened unit template into `/etc/systemd/system/jnos_dashboard.service`:

```bash
sudo cp /opt/jnos-dashboard/deploy/jnos-dashboard.service /etc/systemd/system/jnos_dashboard.service
sudo nano /etc/systemd/system/jnos_dashboard.service
```

Verify these lines match your server:

```ini
[Service]
User=jnosdash
Group=jnosdash
WorkingDirectory=/opt/jnos-dashboard
EnvironmentFile=-/opt/jnos-dashboard/.env
ExecStart=/usr/bin/node server.js
```

- Check `which node` — if Node is installed at `/usr/local/bin/node` instead of `/usr/bin/node`, update `ExecStart=`.
- If you enabled `STATS_DATA_PATH=/opt/jnos-dashboard/data/stats.json` in `.env`, create the directory and uncomment `ReadWritePaths`:
  ```bash
  sudo mkdir -p /opt/jnos-dashboard/data
  sudo chown jnosdash:jnosdash /opt/jnos-dashboard/data
  ```
  and uncomment `ReadWritePaths=/opt/jnos-dashboard/data` in the unit file.

Reload systemd, enable at boot, and start the service:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now jnos_dashboard
sudo systemctl status jnos_dashboard
```

Follow live service logs anytime with:

```bash
journalctl -u jnos_dashboard -f
```

---

## 9. Firewall & Optional HTTPS Reverse Proxy (nginx / Caddy)

### Option A: Direct access limited by firewall (e.g., AMPRNet 44net or LAN)

If you access the dashboard directly on port `3000` without a reverse proxy, restrict port `3000` to your intended network(s):

```bash
# Example: allow AMPRNet 44.0.0.0/8 and local LAN only
sudo ufw allow from 44.0.0.0/8 to any port 3000 proto tcp
sudo ufw allow from 192.168.1.0/24 to any port 3000 proto tcp
```

You can also set `HOST=<your-44net-ip>` in `.env` so Node only binds to that interface.

### Option B: HTTPS behind nginx (recommended for public Internet access)

1. In `/opt/jnos-dashboard/.env`, bind to loopback and trust the local proxy:
   ```env
   HOST=127.0.0.1
   TRUST_PROXY=loopback
   AUTH_COOKIE_SECURE=true
   ```
   Restart: `sudo systemctl restart jnos_dashboard`.

2. Add an nginx server block (with WebSocket upgrade support for Socket.IO):
   ```nginx
   server {
       listen 443 ssl http2;
       server_name jnos.example.org;

       ssl_certificate     /etc/letsencrypt/live/jnos.example.org/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/jnos.example.org/privkey.pem;

       location / {
           proxy_pass http://127.0.0.1:3000;
           proxy_http_version 1.1;
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;

           # Required for Socket.IO WebSockets
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";
           proxy_read_timeout 86400;
       }
   }
   ```

### Option C: HTTPS behind Caddy (automatic TLS)

With the same `.env` settings (`HOST=127.0.0.1`, `TRUST_PROXY=loopback`, `AUTH_COOKIE_SECURE=true`):

```caddyfile
jnos.example.org {
    reverse_proxy 127.0.0.1:3000
}
```

---

## 10. Setting Up Log Rotation (`logrotate`)

Unlike `/jnos/logs/DDMonYY` (which JNOS rotates automatically at midnight), `/jnos/spool/mail.log` and `/jnos/trace.log` grow indefinitely unless rotated. The dashboard **Health** tab warns when either exceeds `LOG_SIZE_WARN_MB` (default 50 MB).

Install the included `logrotate` rule:

```bash
sudo cp /opt/jnos-dashboard/deploy/jnos-dashboard.logrotate /etc/logrotate.d/jnos-dashboard
sudo logrotate -d /etc/logrotate.d/jnos-dashboard   # dry-run check
```

> **Note:** `deploy/jnos-dashboard.logrotate` uses `copytruncate` so the running JNOS process and the dashboard's `tail` watchers keep following the same file without restarting. Verify how your JNOS build opens `mail.log` and `trace.log`—if opened without `O_APPEND`, truncating in place while open can leave leading NUL padding until JNOS reopens the file.

---

## 11. Updating & Maintenance

Pull new releases cleanly from GitHub (your `.env` file is gitignored and untouched):

```bash
cd /opt/jnos-dashboard
sudo -u jnosdash git pull origin main
sudo -u jnosdash npm ci --omit=dev
sudo systemctl restart jnos_dashboard
```

Verify the running version and status:

```bash
git -C /opt/jnos-dashboard log -1 --oneline
sudo systemctl status jnos_dashboard
```

Hard-refresh your browser (`Ctrl+Shift+R`) after updates to clear cached frontend JS/CSS.

---

## 12. Troubleshooting

| Symptom | Likely Cause | Fix |
|---|---|---|
| Browser shows `503` ("credentials are not configured") | `AUTH_ENABLED=true` is set in `.env`, but `AUTH_USERNAME` or `AUTH_PASSWORD_HASH` is blank or `.env` isn't readable by `jnosdash` | Run `npm run hash-password`, populate `.env`, verify `chown jnosdash:jnosdash /opt/jnos-dashboard/.env && chmod 600 /opt/jnos-dashboard/.env`, and restart |
| Login returns `429 Too Many Requests` | 5 failed login attempts from the same IP within 15 minutes | Wait 15 minutes or run `sudo systemctl restart jnos_dashboard` to clear in-memory lockouts |
| Login succeeds, then immediately bounces back to `/login` | `AUTH_COOKIE_SECURE=true` is set while accessing over plain `http://` | Set `AUTH_COOKIE_SECURE=auto` (for HTTP/44net) or serve over HTTPS |
| WebSocket dot stays red behind nginx | Missing WebSocket headers or mismatched `Origin` | Ensure `Upgrade`, `Connection "upgrade"`, and `Host $host` are set in nginx; if accessed under an alternate hostname, add it to `ALLOWED_ORIGINS` |
| **System Console** stops updating after midnight | Timezone mismatch or missing read permission on the newly created `DDMonYY` log | Confirm `LOG_TZ` matches JNOS's timezone, and apply default ACLs (`sudo setfacl -d -m u:jnosdash:rX /jnos/logs`) |
| **AX.25 Trace** pane is empty | No `trace` directive in `autoexec.nos`, or wrong `TRACE_LOG_PATH` | Add `trace <iface> 0111 /jnos/trace.log` in `autoexec.nos` and verify `tail -f /jnos/trace.log` shows packets |
| **Health** shows `AxHeardFile stale` | JNOS isn't saving `AxHeardFile` periodically | Add `at now+0005 "ax25 heard save+"` to `autoexec.nos` (or increase `STALE_HEARD_SECONDS` in `.env`) |
| `Permission denied` in `journalctl -u jnos_dashboard` | Service user cannot read one of the `/jnos` paths | Re-run the `setfacl` commands in [Step 4](#4-creating-a-service-user--read-only-permissions) and test with `sudo -u jnosdash ls /jnos/logs` |
