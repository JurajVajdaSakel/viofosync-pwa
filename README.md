# ViofoSync v3 (PWA)

![CI](https://github.com/JurajVajdaSakel/viofosync-pwa/actions/workflows/ci.yml/badge.svg) ![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)

Self-hosted full-stack TypeScript web app / PWA for syncing, browsing, mapping, editing, and exporting multi-channel Viofo dashcam recordings over Wi-Fi. Runs as a **single Docker container** on a Synology NAS or any always-on host — **no Python and no separate `nginx` sidecar required**.

## Tech Stack

- **Backend (`apps/api`)**: Node 24 LTS, NestJS 12 + Fastify 5 (native `206` byte-range streaming & WebSockets), `better-sqlite3` (WAL mode + versioned additive migrations), `jellyfin-ffmpeg7` (Intel QSV / VAAPI / NVENC / VideoToolbox / software).
- **Frontend (`apps/web`)**: Angular 22 (Standalone, Zoneless, Signals) PWA, Tailwind CSS v4 + custom accessible `vs-*` studio components, `@angular/cdk` virtual scrolling, Lucide icons, MapLibre GL JS v6 — 100% locally bundled assets with zero external runtime CDN tags.
- **Shared (`packages/shared`)**: Single-source camera registry (`F`/`R`/`T`/`I`), Novatek `DESTRUCTIVE_CMDS` denylist, `command_map.json`, Zod v4 schemas, typed WebSocket events, `EditorProject` AST, and export presets.

See [docs/ARCHITECTURE_V3.md](docs/ARCHITECTURE_V3.md) for architecture details and [docs/SYNOLOGY_UPGRADE.md](docs/SYNOLOGY_UPGRADE.md) for the drop-in Synology NAS v2 → v3 upgrade runbook.

## Features

- **Automatic Wi-Fi Sync & GPS Triage**: Copies recordings over Wi-Fi with `ADDRESS` → `ADDRESS_FALLBACK` failover, extracts GPS tracks via HTTP byte-range reads before full video download, skips excluded geofence locations, and flags/prioritizes hard-braking anomalies (`<= -0.45g`).
- **Archive 2.0 & 3-Channel Collage Player**: Synchronized Front/Rear/Tele/Interior playback with master-follower frame sync, 540p `-g 15` scrub proxies, 5 collage/PiP layouts, mirror toggle, license-plate loupe, audio waveforms, MapLibre GL speed-gradient journey maps, and global trip/place/incident search.
- **Studio NLE Timeline Editor**: Resizable multi-track timeline (filmstrips, waveforms, speed/anomaly pins), multi-segment angle cuts, PiP swaps, draggable privacy blur boxes, live telemetry HUD preview + ASS burn-in export, `J/K/L` shuttle & keyboard shortcuts, and server-persisted `editor_projects`.
- **Multi-Format Hardware-Accelerated Exports**: Single-pass FFmpeg `filter_complex` compiler outputting MP4 (H.264/HEVC), WebM (AV1/VP9), size-targeted presets (Discord/Email), GIF/WebP loops, 3CH PNG evidence plates, and SHA-256-manifested Evidence ZIPs (`mp4` + `gpx` + `srt` + GeoJSON/CSV).
- **Multi-Vehicle Profiles**: Manage multiple vehicles/cameras with per-vehicle connection profiles, scopes, triage, retention quotas, badges, and Archive filtering.
- **Live RTSP Viewfinder**: On-demand FFmpeg RTSP → fragmented MP4 / H.264 / 1 fps JPEG bridge with aiming crosshair grid and disconnect `SIGKILL` cleanup.
- **Expiring Signed Share Links**: Generate read-only `/s/<token>` links with SHA-256 hashed tokens, TTL expiry, optional download caps (non-counting `?inline=1` `206` previews), and instant revocation.
- **Home Assistant MQTT, Web Push & Webhooks**: Retained HA auto-discovery sensors/buttons plus zero-dependency RFC 8291/8292 VAPID Web Push and Discord/Pushover/ntfy webhooks.
- **Mobile PWA Polish**: Offline-cached app shell, Web Share Level 2 (with link copy/download fallbacks), and lock-screen Media Session controls.

## Quick Start (Docker / Synology NAS)

Use the included [compose.yaml](compose.yaml) (configured for Synology DSM with Intel iGPU passthrough):

```bash
# Build and start locally or on your NAS (after uncommenting `build: .` in compose.yaml)
docker compose -f compose.yaml up -d --build
```

Key container settings:
- **Volumes**: Keep `/config` on a **local SSD/disk** (SQLite WAL mode lives here, never on NFS/SMB). `/recordings` holds your archive and derived artifacts (`.gpx`, `.thumbs`, `.filmstrips`, `.waveforms`, `.proxies`, `.exports`, `.triage`).
- **Intel iGPU (`QSV` / `VAAPI`)**: Pass `/dev/dri:/dev/dri` and your render node group (e.g. `group_add: ["937"]` on Synology DSM). Verify with `docker exec viofosync vainfo` and check detected encoders in the **Exports** tab (`GET /api/exports/presets`).
- **Upgrading from v2**: Existing `/config/config.json`, `/config/viofosync.db`, and `/recordings` are reused in place with zero re-downloads. v3 automatically creates `/config/viofosync.db.v2.bak` before applying additive migrations. See [docs/SYNOLOGY_UPGRADE.md](docs/SYNOLOGY_UPGRADE.md).

## Local Development & Testing

Requires **Node.js ≥ 22** (Node 24 recommended), native **npm** workspaces, and `ffmpeg` on `$PATH`:

```bash
npm install
npm run local:demo
```

| Command | Purpose |
| --- | --- |
| `npm run local:demo` | Seeds synthetic 3-channel MP4/GPX clips + hard-braking anomaly into `.local-dev/`, starts the Mock Viofo A329S camera (`127.0.0.1:9191`), and launches ViofoSync at `http://127.0.0.1:8080` (password: `viofosync`). |
| `npm run local:reset` | Wipes `.local-dev/`, re-seeds fresh clips/config, and starts demo mode. |
| `npm run local` | Starts the app using existing `.local-dev/` state (or opens `/setup` if empty). Supports `--no-auth`, `--port=`, `--mock-port=`, `--build`. |
| `npm run local:dev` | Runs the NestJS API (`:8080`) + Mock A329S camera alongside Angular HMR (`http://localhost:4200`). |
| `npm run test:local` | Automated smoke test (v2 → v3 `.v2.bak` migration, login, live Mock A329S `F+R+T` probe, `/s/:token` SPA route). |
| `npm run build` | Builds `@viofosync/shared`, `@viofosync/api`, and `@viofosync/web`. |
| `npm run typecheck && npm run lint && npm test` | Runs TypeScript checks, invariants + Fallow dead-code/architecture checks, and all Vitest suites. |

## Camera Control Safety Model

Camera control drives the undocumented Novatek netapp HTTP interface (`http://<cam>/?custom=1&cmd=<id>&par=<value>`) using the per-model command map at [packages/shared/src/data/command_map.json](packages/shared/src/data/command_map.json).

- **Hard-blocked destructive commands**: `DESTRUCTIVE_CMDS` in [packages/shared/src/novatek.ts](packages/shared/src/novatek.ts) (`3010`, `3011`, `3013`, `3018`, `3023`, `4003`, `8230`, `9316`, `9317`) are refused before any HTTP request is built (`4003` delete is permitted only through the verified post-download or explicit user-confirmed flow).
- **Bounded concurrency**: All camera I/O flows through `CameraConnectionCoordinator` (max 3 sockets total, mutex of 1 for control commands).
- **Write verification & active-recording safety**: Writes are allow-listed to enumerated options and read back to confirm; active-recording segments are gated via `cmd=3014` / `cmd=2001`.

## Credits & License

Originally forked from [RobXYZ/viofosync](https://github.com/RobXYZ/viofosync) (MIT). Credits to [@RobXYZ](https://github.com/RobXYZ), [@droomurray](https://github.com/droomurray), [@jusii](https://github.com/jusii), [@nittanygeek](https://github.com/nittanygeek), [@Anonymouse6661](https://github.com/Anonymouse6661), and [sergei.nz](https://sergei.nz/extracting-gps-data-from-viofo-a119-and-other-novatek-powered-cameras/) for the Novatek GPS extraction method.

This software is unaffiliated with Viofo or any other vendor. Keep behind your trusted LAN or VPN.

MIT — see [LICENSE](LICENSE).
