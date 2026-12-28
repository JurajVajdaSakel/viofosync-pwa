# ViofoSync — Engineering, Safety & Architecture Rules

These always-on invariants govern both the stabilized Python v2 codebase (`viofosync_lib/`, `web/`) and the target full-stack TypeScript v3 monorepo (`apps/api/`, `apps/web/`, `packages/shared/`). For detailed procedures, activate the matching skill in `.agents/plugins/viofosync/skills/`.

## 1. Novatek Dashcam Hardware Safety Invariants
- **Protected Destructive Command Denylist**: Never remove, weaken, or bypass `DESTRUCTIVE_CMDS` in `viofosync_lib/_control.py` (or its TypeScript equivalent):
  - `3010` (format SD card), `3011` (factory reset), `3013` (undocumented — wedges camera daemon), `3018` (restart Wi-Fi), `3023` (remove/kick user), `4003` (raw file delete — permitted **only** through the verified 3-guard post-download or explicit user-confirmed delete flow), `8230` (reboot device), `9316` (delete SSD file), `9317` (format SSD).
- **Concurrency Ceiling (~3 Connections)**: The Novatek HTTP daemon drops/resets connections above ~3 concurrent sockets and serves control commands one at a time. All camera I/O (control `cmd=*`, GPS triage `RangeReader`, clip downloads) MUST pass through a shared bounded coordinator (semaphore of max 3 total; mutex of 1 for control commands).
- **Primary / Fallback Failover**: Always honor `ADDRESS` -> `ADDRESS_FALLBACK` failover consistently across sync worker, GPS triage, archive operations, and live Camera Control routes.
- **Active-Recording Safety**: Never trust `moov` presence alone as proof a segment is finalized (current A229/A329 firmware reserve `moov` at the front and grow it live). Gate the newest capture group with `cmd=3014` (`cmd=2001` record flag) and keep the outgrows-expected-size abort safeguard.

## 2. Synology NAS, Docker & Storage Compatibility Invariants
- **SQLite Location**: State DB (`/config/viofosync.db`, WAL mode) and `/config/config.json` MUST reside on `/config` (local disk/SSD), never on `/recordings` (which may be an NFS/SMB/Synology shared folder where WAL mmap locking can corrupt data).
- **Drop-In v2 -> v3 Compatibility**: Preserve 100% backward compatibility with existing `/config/config.json`, `/config/viofosync.db`, and `/recordings` layout (`.gpx` sidecars, `.thumbs`, `.filmstrips`, `.exports`, `.triage`, `.proxies`). Upgrading on Synology NAS must never require re-downloading footage.
- **Container User & GPU Passthrough**: Preserve `PUID`/`PGID` mapping, `setuid.sh` `/dev/dri/renderD*` group auto-detection (including Synology `group_add: ["937"]`), `exec gosu dashcam` (**user-only form** so `initgroups()` retains supplementary GPU groups!), and `jellyfin-ffmpeg7` for Intel Gemini Lake Gen 9.5 QuickSync (QSV) + VAAPI.

## 3. Target Frontend Standards (`apps/web`: Angular 22 PWA + PrimeNG 22 + Tailwind CSS v4)
- **Standalone & OnPush Zoneless**: Every component uses `ChangeDetectionStrategy.OnPush` and zoneless change detection. Omit redundant `standalone: true` in Angular 22.
- **Signals-First Reactivity**: Use `signal()`, `computed()`, `linkedSignal()`, `input()`, `output()`, `model()`, and `inject()`. Never mutate signals inside `computed()`. Use `@if`, `@for (...; track ...)`, `@switch`, and `@defer`; never import `*ngIf` or `*ngFor`. Virtualize lists with `>= 100` rows via `@angular/cdk/scrolling`.
- **UI Stack & Offline-First Assets**: Pair **PrimeNG v22** (Aura theme bridged to oklch design tokens) with **Tailwind CSS v4** and **MapLibre GL JS**. Bundle **all** scripts, styles, fonts, icons, and map library assets locally — **zero external runtime CDN `<script>`/`<link>` tags** (e.g., `unpkg.com`, `cdn.jsdelivr.net`, `cdnjs.cloudflare.com`) so offline LAN and in-car hotspot sessions never fail.
- **Security & WCAG 2.2 AA**: Zero `DomSanitizer.bypassSecurityTrust*()`. Use SVG / Lucide / PrimeIcons only (no Unicode emoji controls). Never use `maximum-scale=1` or `user-scalable=no` in viewport meta tags; scope `touch-action: none` strictly to timeline/map gesture surfaces. Maintain `>= 4.5:1` contrast in both Dark and Light themes.

## 4. Target Backend & Media Standards (`apps/api`: NestJS 12 + Fastify + Drizzle/better-sqlite3 + FFmpeg)
- **Native Video Streaming**: Use `@nestjs/platform-fastify` with native byte-range (`206 Partial Content`) streaming and immediate file-descriptor cleanup on client disconnect (eliminating the separate `nginx` container). Keep inline playback (`?inline=1`, no `Content-Disposition: attachment`) distinct from file downloads.
- **Database Safety**: Use `better-sqlite3` with Drizzle ORM and versioned migrations. Never generate unbounded `IN (?, ?, ...)` clauses (SQLite limit: 32,766 params; use temp tables or `json_each()`).
- **Auth & CSRF**: Use `HttpOnly; SameSite=Lax` signed session cookies and verify session-bound `X-CSRF-Token` on every state-mutating route (`POST`, `PUT`, `PATCH`, `DELETE`). Secret rotation MUST rotate `SESSION_SECRET` server-side so all existing sessions invalidate immediately.
- **Media Pipeline**: Use single-pass FFmpeg `filter_complex` (`xstack`/`overlay`/`trim`/`setpts`), probe maximum source resolution across **all** included segments (never silently downscale 4K timelines to a 1080p first segment), avoid double lossy AAC encoding, and runtime-test hardware encoders (`qsv`, `vaapi`, `nvenc`, `videotoolbox`) before advertising them.

## 5. Phase Gate & Fallow Code-Quality Discipline
- Complete and verify each phase independently before starting the next phase.
- Run `node scripts/verify-agentic-invariants.mjs`, `fallow audit`, `fallow architecture`, `fallow security`, `fallow review`, linter/typecheck, and the full test suite at the end of every phase. Fix findings and confirm clean `git status` / `git diff` before advancing.
