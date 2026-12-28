# Upgrading ViofoSync on Synology NAS (DSM Container Manager / Docker Compose)

This runbook walks through a **zero-re-download, drop-in upgrade** from **ViofoSync v2 (Python + optional nginx)** to **ViofoSync v3 (Node 24 + NestJS/Fastify + Angular 22 PWA)** on a Synology NAS (e.g., DS920+, DS423+, DS224+, or any Intel/AMD/ARM Synology running DSM 7.x Container Manager).

---

## What Changes (and What Stays Identical)

| Area | v2 (Current) | v3 (Upgraded) |
| :--- | :--- | :--- |
| **Runtime** | Python 3.12 + FastAPI + Uvicorn | Node 24 LTS + NestJS 12 + Fastify |
| **Frontend** | Vanilla JS + CDN Leaflet | Angular 22 PWA + PrimeNG 22 + Tailwind v4 + bundled MapLibre GL |
| **Video Streaming** | Optional separate `viofosync-nginx` container | **Built into Fastify** (native `sendfile` + `206` ranges + Safari abort cleanup) |
| **FFmpeg / GPU** | `jellyfin-ffmpeg7` (QSV/VAAPI) | **Same `jellyfin-ffmpeg7`** (Gen 9.5 Gemini Lake QSV + VAAPI + NVENC + VideoToolbox) |
| **`/config` Volume** | `config.json` + `viofosync.db` (WAL) | **100% reused in place** (auto-backed up to `viofosync.db.v2.bak` before additive migration) |
| **`/recordings` Volume** | MP4s, `.gpx`, `.thumbs`, `.filmstrips`, `.exports`, `.triage` | **100% reused in place** (+ new optional `.proxies` and `.waveforms`) |
| **Login & HA MQTT** | bcrypt `WEB_PASSWORD_HASH` + Home Assistant discovery | **Preserved verbatim** — no re-login config changes or broken HA entities |

---

## Step 1: Take a Pre-Upgrade Safety Snapshot (SSH)

SSH into your Synology NAS and back up your `/config` folder cleanly using SQLite's online backup (never just copy a live `-wal` file without stopping the container or using `.backup`):

```bash
# Adjust paths to match your Synology shared folders
CONFIG_DIR="/volume1/docker/viofosync/config"
STAMP="$(date +%Y%m%d_%H%M%S)"
BACKUP_DIR="/volume1/docker/viofosync/backups/pre-v3-${STAMP}"

mkdir -p "$BACKUP_DIR"

# Stop the running container cleanly so WAL flushes to viofosync.db
docker compose -f /volume1/docker/viofosync/docker-compose.yml stop viofosync

# Snapshot config.json and the SQLite state database
cp -a "$CONFIG_DIR/config.json" "$BACKUP_DIR/"
cp -a "$CONFIG_DIR/viofosync.db" "$BACKUP_DIR/"
[ -f "$CONFIG_DIR/viofosync.db-wal" ] && cp -a "$CONFIG_DIR/viofosync.db-wal" "$BACKUP_DIR/"
[ -f "$CONFIG_DIR/viofosync.db-shm" ] && cp -a "$CONFIG_DIR/viofosync.db-shm" "$BACKUP_DIR/"

ls -lh "$BACKUP_DIR"
```

> **Reminder:** Keep `/config` on a **local Synology volume** (e.g., `/volume1/docker/viofosync/config`, ideally SSD/NVMe cache). Only `/recordings` should point at a large HDD shared folder or NFS mount.

---

## Step 2: Check Your Synology iGPU Render Group GID

If you pass through `/dev/dri` for Intel QuickSync (`QSV`) / `VAAPI` hardware-accelerated 3-channel collage exports and 540p scrub proxies, confirm the GID owning `/dev/dri/renderD128`:

```bash
stat -c '%g' /dev/dri/renderD128
# Common value on Synology DSM 7 (e.g., DS920+): 937
```

Note that number for `group_add` in `docker-compose.yml`.

---

## Step 3: Update `docker-compose.yml`

Remove the optional `nginx` sidecar service (no longer needed!) and restore `ports: ["8080:8080"]` directly on `viofosync`. Keep your exact `volumes`, `PUID`, `PGID`, `TZ`, `devices`, and `group_add`.

### Before (v2 with optional nginx)

```yaml
services:
  viofosync:
    image: robxyz/viofosync:2
    container_name: viofosync
    restart: unless-stopped
    devices:
      - /dev/dri:/dev/dri
    group_add:
      - "937"
    volumes:
      - /volume1/docker/viofosync/config:/config
      - /volume1/dashcam:/recordings:rw
    environment:
      PUID: 1026
      PGID: 100
      TZ: America/Toronto

  nginx:
    image: nginx:1.27-alpine
    container_name: viofosync-nginx
    restart: unless-stopped
    depends_on:
      - viofosync
    ports:
      - "8080:8080"
    volumes:
      - ./nginx/viofosync.conf:/etc/nginx/conf.d/default.conf:ro
      - /volume1/dashcam:/recordings:ro
```

### After (v3 — single container, no nginx required)

```yaml
services:
  viofosync:
    image: robxyz/viofosync:3   # or your locally built v3 image tag
    container_name: viofosync
    restart: unless-stopped
    ports:
      - "8080:8080"
    devices:
      - /dev/dri:/dev/dri
    group_add:
      - "937"   # Replace with output of `stat -c '%g' /dev/dri/renderD128`
    volumes:
      # Same local-volume config folder (config.json + viofosync.db)
      - /volume1/docker/viofosync/config:/config
      # Same recordings share — zero re-downloads
      - /volume1/dashcam:/recordings:rw
    environment:
      PUID: 1026
      PGID: 100
      TZ: America/Toronto
```

> **DSM Reverse Proxy / WebSockets Note:** If you access ViofoSync externally through Synology DSM *Control Panel → Login Portal → Reverse Proxy* (HTTPS), ensure you add the **WebSocket** custom header rule (`Upgrade` = `$http_upgrade`, `Connection` = `$connection_upgrade`) so live sync/export progress stays connected.

---

## Step 4: Pull & Start (Automatic Zero-Downtime Data Migration)

```bash
cd /volume1/docker/viofosync
docker compose pull
docker compose up -d --remove-orphans
docker compose logs -f viofosync
```

### What Happens Automatically on First Boot of v3
1. **Privilege & GPU setup**: `setuid.sh` maps `PUID`/`PGID` and adds `dashcam` to the `/dev/dri/renderD128` group (`937`), then drops privileges with `exec gosu dashcam` so supplementary groups remain active.
2. **Automatic DB backup**: When Drizzle detects an existing v2 `viofosync.db`, it creates `/config/viofosync.db.v2.bak` atomically before migrating.
3. **Additive schema migration**: All existing tables (`clip_index`, `download_queue`, `export_jobs`, `derive_queue`, `geocode_cache`, `kv`, `app_log`) are preserved untouched. New v3 tables (`cameras`, `editor_projects`, `share_links`, `clip_anomalies`, `clip_waveforms`) are added idempotently, and your existing `ADDRESS` / `ADDRESS_FALLBACK` settings are seeded as the default vehicle row in `cameras`.
4. **Hardware encoder probe**: Startup runs a 1-frame encode test against `qsv`, `vaapi`, `nvenc`, `videotoolbox`, and `software` (for both H.264 and HEVC) and logs available accelerators.
5. **Fast startup**: Existing `.MP4` files, `.gpx` sidecars, `.thumbs`, `.filmstrips`, `.exports`, and `.triage` skeletons are reused immediately. New optional `.proxies` (540p scrub proxies) and `.waveforms` generate lazily/eagerly in the background without blocking playback.

---

## Step 5: Post-Upgrade Verification Checklist

```bash
# 1. Confirm Intel iGPU QuickSync / VAAPI access inside container
docker exec viofosync vainfo

# 2. Confirm HTTP health & API response
curl -sf http://localhost:8080/api/auth/check; echo "HTTP=$?"
# (401 expected when logged out; 204 when password login is disabled)

# 3. Confirm startup logs show hardware encoders and no SQLite/WAL warnings
docker logs --tail 100 viofosync | grep -E "encoder available|migration|ERROR|WARN"
```

In your browser:
1. Hard-refresh (`Cmd+Shift+R` / `Ctrl+Shift+R`) so the new Angular 22 PWA service worker installs cleanly.
2. Confirm your existing **Archive** days, **Journey maps**, **Downloads queue**, **Camera control**, **Settings**, and **MQTT** Home Assistant sensors all appear intact.
3. Play a 3-channel clip in **Collage** view (and verify Safari seeking works smoothly with zero `viofosync-nginx` container).
4. Optional: click **Install App** in your browser address bar to install ViofoSync as a desktop/mobile PWA.

---

## Step 6: 30-Second Rollback Plan

If anything unexpected occurs during upgrade, rolling back to v2 takes under a minute:

```bash
cd /volume1/docker/viofosync
docker compose stop viofosync

# Restore your v2 snapshot (or the automatic viofosync.db.v2.bak)
cp -a /volume1/docker/viofosync/backups/pre-v3-<STAMP>/config.json /volume1/docker/viofosync/config/
cp -a /volume1/docker/viofosync/backups/pre-v3-<STAMP>/viofosync.db /volume1/docker/viofosync/config/
rm -f /volume1/docker/viofosync/config/viofosync.db-wal /volume1/docker/viofosync/config/viofosync.db-shm

# Point docker-compose.yml back to robxyz/viofosync:2 (and re-enable nginx if desired)
docker compose up -d
```
