---
name: nestjs-fastify-sqlite-nas
description: >-
  Use when building or modifying the ViofoSync v3 NestJS 12 + Fastify backend
  (`apps/api`), direct better-sqlite3 schema/migrations, native 206
  byte-range video streaming, MQTT Home Assistant discovery, Web Push/webhooks,
  multi-vehicle cameras table, or Synology NAS Docker packaging/upgrades.
---

# NestJS 12 + Fastify + SQLite + Synology NAS Skill

## Backend Architecture Rules
1. **Fastify Native Video Streaming (Zero Nginx Container)**:
   - Use `@nestjs/platform-fastify`. Stream clip/export MP4s with `fs.createReadStream(path, { start, end })` honoring `Range: bytes=...` (`206 Partial Content`, `Accept-Ranges: bytes`, `416` on invalid range).
   - Destroy the file stream immediately on `reply.raw.on('close', ...)` so Safari's rapid range cancellations never leak file descriptors or thrash NAS disks.
   - Set `Content-Disposition: inline` (or omit) when `?inline=1`; set `attachment; filename*=UTF-8''...` for downloads.
2. **Database & v2 -> v3 Seamless Migration**:
   - Open a **single persistent** `better-sqlite3` connection at `/config/viofosync.db` with `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 30000;`.
   - Warn at startup if `/config` sits on NFS/CIFS/SMB (`statfs` / `/proc/mounts` check).
   - Before running additive v3 SQLite migrations (`cameras`, `editor_projects`, `share_links`, `clip_anomalies`, `clip_waveforms`, `journey_summaries`) in `apps/api/src/db/migrator.ts` on an existing v2 DB, copy a backup `viofosync.db.v2.bak` atomically so rollback takes 30 seconds.
   - Never use unbounded `IN (?, ?, ...)` clauses; use `json_each(?)` or temp tables for large sets (`> 999` items).
3. **Auth, CSRF & Multi-Vehicle Safety**:
   - Keep `bcrypt` hash compatibility with existing v2 `config.json` `WEB_PASSWORD_HASH`.
   - Signed `HttpOnly; SameSite=Lax` session cookie + session-bound `X-CSRF-Token` required on all mutating routes (`POST`, `PUT`, `PATCH`, `DELETE`).
   - `POST /api/settings/rotate-secret` MUST rotate `SESSION_SECRET` in `config.json` and in-memory signer so every active session immediately fails with `401`.
4. **Synology NAS & Docker Packaging**:
   - Multi-stage build on `node:24-bookworm-slim` (or `node:22-bookworm-slim`) + `jellyfin-ffmpeg7` (symlinking `/usr/lib/jellyfin-ffmpeg/{ffmpeg,ffprobe}` into `/usr/local/bin/`) + `gosu` + `vainfo`.
   - Preserve `PUID`/`PGID` + `setuid.sh` render-node GID auto-detection (including Synology `group_add: ["937"]`) and `exec gosu dashcam ...`.
   - Serve built Angular PWA assets from Fastify with `Cache-Control: no-cache, no-store, must-revalidate` on `index.html`, `ngsw.json`, `ngsw-worker.js`, and `manifest.webmanifest`.
