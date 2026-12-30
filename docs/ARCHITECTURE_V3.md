# ViofoSync v3 — Full-Stack TypeScript Architecture & Roadmap

This document specifies the target **100% Node.js / TypeScript** architecture for **ViofoSync v3** (eliminating Python entirely), covering the native `npm` workspaces monorepo layout, all flagship features, missed product opportunities, and phased review gates.

> **Prerequisite:** Phase 0 (current v2 bug fixes & stabilization) and the agentic setup (`.agents/plugins/viofosync/`, Fallow, `skills.sh`) must pass all verification gates before Phase 1 begins.

---

## 1. Technology Stack & Monorepo Structure

```text
viofosync/
├── apps/
│   ├── api/                 # NestJS 12 + @nestjs/platform-fastify (Node 24 LTS)
│   │   ├── src/
│   │   │   ├── auth/        # bcrypt cookie auth, CSRF binding, real secret rotation
│   │   │   ├── cameras/     # Multi-vehicle registry + CameraConnectionCoordinator
│   │   │   ├── novatek/     # HTTP client, DESTRUCTIVE_CMDS denylist, RangeReader, RTSP bridge
│   │   │   ├── gps/         # Buffer/DataView MP4 moov/GPS parser, clock rebase, anomaly detector
│   │   │   ├── archive/     # Scanner, day/journey APIs, global search, Fastify 206 streamer
│   │   │   ├── media/       # DeriveWorker (thumbs, filmstrips, 540p proxies, waveforms)
│   │   │   ├── exports/     # Single-pass FFmpeg FilterGraph Builder (collage, HEVC/AV1, ZIPs)
│   │   │   ├── editor/      # Server-persisted editor_projects CRUD
│   │   │   ├── queue/       # Download worker, GPS triage, geofence auto-skip, retention
│   │   │   ├── shares/      # Signed expiring share links for exported clips
│   │   │   ├── notify/      # mqtt.js (Home Assistant discovery) + Web Push + webhooks
│   │   │   └── db/          # better-sqlite3 (WAL) + v2->v3 auto-migrator
│   └── web/                 # Angular 22 Standalone/Zoneless/Signals PWA
│       ├── src/app/
│       │   ├── core/        # Signals stores, WS client, auth/CSRF interceptor, PWA service
│       │   ├── features/
│       │   │   ├── archive/ # Day browser, MapLibre journey cards, global search
│       │   │   ├── player/  # Synchronized 3CH collage player, double-buffering, plate loupe
│       │   │   ├── editor/  # Resizable NLE, live compositor, waveform/speed tracks
│       │   │   ├── exports/ # Preset picker, live Signal progress bars, evidence ZIP & share
│       │   │   ├── queue/   # CDK virtualized download queue & manual import
│       │   │   ├── camera/  # Multi-vehicle switcher, settings, GPS/geofence, RTSP viewfinder
│       │   │   ├── logs/    # CDK virtualized live-tail log viewer
│       │   │   └── settings/# Typed settings forms, locations map, MQTT, webhooks, security
│       │   └── shared/      # Reusable Tailwind v4 `vs-*` studio components
├── packages/
│   └── shared/              # Camera registry, Zod DTOs, WS event union, EditorProject AST
├── .agents/plugins/viofosync/
├── .fallowrc.jsonc
└── docker/                  # Single-stage runtime: node:24-bookworm-slim + jellyfin-ffmpeg7
```

### Key Architectural Wins Over v2
1. **Zero Python, Single Language**: Shared TypeScript DTOs, WS event unions, camera registry (`F`/`R`/`T`/`I`), and `EditorProject` AST across API & PWA.
2. **No Separate `nginx` Container**: Fastify streams `206 Partial Content` directly via kernel `sendfile` and destroys the read stream on `reply.raw.on('close')`, fixing Safari range storms natively.
3. **5–10× Faster Binary & SQLite I/O**: Persistent `better-sqlite3` WAL connection + V8 `Buffer`/`DataView` MP4 `moov`/`gps ` scanning.
4. **Coordinated Dashcam Access**: A single `CameraConnectionCoordinator` enforces the Novatek ~3-socket limit (max 1 control call OR up to 3 `RangeReader` triage reads), interlocks opt-in SSD storage switching (`cmd=9327`) against active downloads, and handles Primary → Alternative failover (with fast `cmd=3016` heartbeat probing) across *all* endpoints.
5. **100% Offline-Safe Angular 22 PWA**: Locally bundled Tailwind CSS v4, custom `vs-*` UI components, Lucide icons, and MapLibre GL JS (zero `unpkg.com` dependencies) with NGSW caching for instant mobile/desktop launch even on an in-car hotspot.
6. **Hardware Telemetry & Direct Camera Controls**: Conditional reporting (zero fabricated defaults) for vehicle battery voltage (`9344`, with MQTT HA discovery + low-voltage cooldown alerts), hardwire ACC status (`9345`), external SSD free space (`9326`), active clip elapsed timer (`2016`), paginated file listing (`9328` with fallback), on-demand remote clip thumbnails (`4001`/`4002` with JPEG magic validation & circuit breaker), smart RTSP viewfinder (`2019` discovery, `2015` lifecycle, `8202`/`3028` lens switching, `2017` snapshots), recording toggle (`2001`), clock sync (`3005`/`3006` + optional 12h no-GPS-fix auto-sync), Auto-HDR schedule (`8251`/`8252`), and ASCII-sanitized watermarks (`8218`/`8228`, `8219`/`8229`).

---

## 2. Database Schema Additions (Additive over v2 SQLite)

Existing v2 tables (`clip_index`, `download_queue`, `export_jobs`, `derive_queue`, `geocode_cache`, `kv`, `app_log`) remain intact. Additive v3 tables:

- **`cameras`**: Multi-vehicle registry (`id`, `name`, `plate`, `color`, `address_primary`, `address_fallback`, `primary_scope`, `alternative_scope`, `primary_gps_triage`, `alternative_gps_triage`, `retention_max_days`, `retention_quota_gb`, `delete_after_download`, `delete_ro_after_download`, `is_default`).
- **`clip_index.camera_id`** (nullable FK defaulting to default camera), **`clip_index.event_kind`** (`'normal' | 'parking' | 'event' | 'ro'`).
- **`clip_anomalies`**: Auto-detected GPS/G-sensor events (`id`, `clip_id`, `queue_id`, `ts`, `kind` [`hard_brake` | `hard_accel` | `sharp_turn` | `impact_e`], `peak_g`, `speed_mps`, `lat`, `lon`).
- **`clip_waveforms`**: Metadata pointing to `.waveforms/<clip_id>.json` normalized peak buckets.
- **`editor_projects`**: Server-persisted timeline edits (`id`, `camera_id`, `title`, `date`, `journey_idx`, `in_ts`, `out_ts`, `project_json`, `updated_at`).
- **`share_links`**: Optional expiring read-only clip links (`id`, `token_hash`, `export_job_id`, `expires_at`, `max_downloads`, `downloads`, `created_at`).
- **`push_subscriptions`**: Web Push endpoints for browser/mobile alerts.

---

## 3. Flagship Features & Product Opportunities

### A. Synchronized 3-Channel Collage Viewer & Two-Tier Scrub Proxies
- **540p `-g 15` Scrub Proxies**: Optional `DeriveWorker` tier (`.proxies/<id>_540p.mp4`, ~1.5 Mbps each). Three simultaneous streams use **~4.5 Mbps** (vs ~110 Mbps raw 4K/2K HEVC), enabling smooth scrubbing on mobile VPN/Wi-Fi. Automatically swaps to original 4K when paused or zoomed in.
- **Master-Follower Sync Engine**: Front `<video>` acts as master (audio + GPS clock). Rear & Interior/Tele followers sync via `requestVideoFrameCallback`: `<25ms` untouched, `25–120ms` micro-adjusted `playbackRate` (`0.97–1.03`), `>120ms` or seek snaps `currentTime`. If any channel buffers (`waiting`), the group pauses and resumes together.
- **Gapless Double-Buffering**: Preloads the next 60s capture segment 5s before EOF in hidden standby `<video>` elements — zero black flash across minute boundaries.
- **5 Interactive Collage Layouts**:
  1. **Hero Top + Dual Split** (`Front` top 100%×60%, `Rear` & `Interior/Tele` bottom 50%×40%).
  2. **Cinema Asymmetric** (`Front` left 2/3, `Rear` + `Interior/Tele` stacked right 1/3).
  3. **2×2 Quad + Live Map** (`Front`, `Rear`, `Interior/Tele`, plus live MapLibre route/speed tile).
  4. **Dual-PiP** (any main fullscreen + draggable/resizable corner insets).
  5. **Vertical 9:16 3-Stack** (`1080×1920` for mobile/Reels/WhatsApp).
- **Per-Lens Horizontal Mirror Toggle**, **4× Interactive License-Plate Loupe** (scroll-zoom + contrast/brightness/exposure CSS filter), and **1-Click 3-Channel Synchronized PNG Evidence Snapshot**.

### B. Studio NLE Timeline Editor
- **Resizable NLE Workspace**: Multi-cam/collage stage + MapLibre live vehicle marker + multi-track timeline.
- **Live Compositor Preview**: Renders actual synchronized video streams inside PiP insets and collage cells (plus live telemetry HUD preview).
- **Rich Multi-Track Timeline**:
  - Camera filmstrip tracks (`Front`, `Rear`, `Interior`/`Tele`).
  - **Audio Waveform Peak Track** (`.waveforms/<id>.json` — spot horns, collisions, voices immediately).
  - **GPS Speed Curve & Anomaly Pin Track** (automatic pins for `RO`, `E` impact, and `hard_brake` events).
- **Per-Segment Controls**: Layout switching, corner/size/opacity PiP customization, **Audio Mute Toggle**, **Privacy Blur/Redaction Box** (hide plates/faces in shared clips), and **Telemetry HUD Burn-In** toggle (speed `km/h`/`mph`, timestamp, coordinates, mini trace).
- **Server-Persisted `editor_projects`**: Seamlessly start editing on desktop and finish on phone.

### C. Multi-Format & Multi-Preset Export Engine
Declarative single-pass FFmpeg `filter_complex` builder (`xstack`/`overlay`/`trim`/`setpts`) probing **max resolution across all segments** and encoding audio **once** from lossless PCM `.wav`:
- **MP4 (H.264 / AVC)** — Universal compatibility (`1080p`/`1440p`/`4K`, QSV/VAAPI/NVENC/VideoToolbox/libx264).
- **MP4 / MKV (H.265 / HEVC)** — Hardware-accelerated 4K archiving (~45% smaller).
- **WebM (AV1 / VP9)** — High-efficiency web sharing.
- **Size-Target Social Presets** — *Fit under 25 MB (Discord/Email)* or *Fit under 50 MB* (duration-based bitrate math + automatic resolution step-down).
- **Animated WebP / GIF** — Quick 5–15s incident loops.
- **3-Channel Evidence Snapshot Plate** — Full-res synchronized stills stitched with timestamp & GPS header.
- **Insurance / Evidence ZIP Bundle** — Exported `.mp4` + `.gpx` route + `.srt` soft telemetry subtitles + GeoJSON/CSV + `SHA256SUMS.txt` integrity manifest.

### D. Missed Product Opportunities
1. **Multi-Vehicle / Multi-Camera Profiles**: Single container handles 2+ cars with per-vehicle filtering, colors, connection profiles, and retention quotas.
2. **Global Trip, Place, Speed & Incident Search**: Search across all days by street name (`geocode_cache` + named locations), `RO`/impact events, hard-braking anomalies, speed range, or date range.
3. **Hard-Braking / Incident Auto-Tagging During GPS Triage**: Computes `d(speed)/dt` on 1 Hz fixes before video download; flags `<= -0.45g` braking events and auto-prioritizes all 3 channels of that capture to download first.
4. **Live Camera RTSP Viewfinder**: On-demand FFmpeg RTSP → fragmented MP4/HLS bridge inside the Camera tab for aiming newly mounted lenses live in the browser.
5. **Shareable Expiring Clips**: Generate signed read-only links (`/s/<token>`) with expiration TTL & optional download cap.
6. **Web Push & Webhook Notifications**: Native Web Push + ntfy/Pushover/Discord webhooks (*"Impact clip synced"*, *"Disk 90% full"*, *"Export ready"*) alongside Home Assistant MQTT.
7. **Mobile PWA Polish**: Bottom navigation bar, Media Session API lock-screen controls, and **Web Share API** (`navigator.share` video files directly to Messages/WhatsApp/AirDrop).

---

## 4. Phased Implementation Plan & Review Gates

| Phase | Scope | Mandatory Exit Gate (Before Next Phase) |
| :--- | :--- | :--- |
| **Phase 0** *(current)* | Agentic setup + 10 v2 bug/perf fixes + local Leaflet + docs | `verify-agentic-invariants.mjs`, `ruff`, full `pytest`, `fallow` check |
| **Phase 1** | Native `npm` workspaces monorepo (`apps/api` NestJS/Fastify + `apps/web` Angular 22 PWA + Tailwind v4 + `packages/shared`), `better-sqlite3` + v2->v3 auto-migrator, Auth/CSRF/rotation, Settings, virtualized Queue & Logs, `CameraConnectionCoordinator`, single-container Docker | Unit + integration tests (porting pytest contracts), `fallow audit`/`architecture`/`security`/`review`, Synology Docker dry-run on copied v2 `/config` |
| **Phase 2** | Archive Browser 2.0, **Master-Follower 3CH Collage Player**, gapless double-buffering, 540p scrub proxies, plate loupe, mirror toggle, MapLibre GL speed-gradient routes, waveform extraction, deceleration anomaly auto-tagging, Global Search | E2E multi-cam sync verification, proxy bandwidth test, `fallow review` + full suite |
| **Phase 3** | **Studio NLE Timeline Editor**: resizable split workspace, live multi-cam/collage compositor, waveform + speed/anomaly tracks, mute/blur/HUD preview, server-persisted `editor_projects` | Playwright drag/cut/save/reload test, keyboard shortcut audit, `fallow review` |
| **Phase 4** | **Multi-Format Export Engine**: single-pass FFmpeg FilterGraph Builder, H.264/HEVC/AV1/WebM, <25MB/<50MB presets, GIF/WebP, 3CH PNG plates, `.srt`/`.gpx`/SHA-256 Evidence ZIPs, real-time Signal progress | FFmpeg golden-command unit tests (QSV/VAAPI/NVENC/VT/SW) + real sample clip renders |
| **Phase 5** | **Multi-Vehicle registry**, **Live RTSP Viewfinder**, **Expiring Share Links**, **Web Push & Webhooks**, mobile PWA bottom-nav + Web Share API, Synology production cutover | Full security/CSRF audit, Lighthouse PWA audit, `fallow review`, live Synology verification |
