# ViofoSync — AI Agent Guidelines (`AGENTS.md`)

Welcome to **ViofoSync**, a self-hosted web app for syncing, browsing, mapping, editing, and exporting multi-channel Viofo dashcam recordings over Wi-Fi.

Currently stabilizing **v2 (Python FastAPI + vanilla JS)** in **Phase 0**, with full-stack TypeScript **v3 (Angular 22 PWA + PrimeNG 22 + Tailwind v4 + NestJS 12/Fastify + Drizzle/better-sqlite3)** planned in [docs/ARCHITECTURE_V3.md](docs/ARCHITECTURE_V3.md) and Synology NAS migration in [docs/SYNOLOGY_UPGRADE.md](docs/SYNOLOGY_UPGRADE.md).

## Antigravity Workspace Plugin (`.agents/plugins/viofosync/`)

All project customizations are packaged as a single Git-tracked plugin:

- **Always-On Rules**: `.agents/plugins/viofosync/rules/AGENTS.md` — Novatek hardware safety, Synology NAS / Docker compatibility, Angular 22 PWA + PrimeNG 22 + Tailwind v4 standards, NestJS 12 + Fastify + FFmpeg media invariants, and phase-gate discipline.
- **MCP Servers**: `.agents/plugins/viofosync/mcp_config.json` — `viofosync_angular-cli` and `viofosync_fallow` (both secret-free).
- **Deterministic Lifecycle Hooks**: `.agents/plugins/viofosync/hooks.json` — guards `.env`/`.dev.vars`, blocks `bypassSecurityTrust*`, blocks external CDN tags in HTML, guards `DESTRUCTIVE_CMDS` in `viofosync_lib/_control.py`, gates `docker push` / force-push / destructive Novatek HTTP calls, and runs `scripts/verify-agentic-invariants.mjs` on turn stop.
- **Domain Skills** (`.agents/plugins/viofosync/skills/`):
  - `viofo-novatek-protocol` — Novatek netapp HTTP commands, MP4 `moov`/`GPS ` binary parsing, `RangeReader` triage, deceleration anomalies, RTSP viewfinder, and failover coordinator.
  - `multicam-video-ffmpeg` — 3-channel sync engine, 540p scrub proxies, collage layouts, single-pass `jellyfin-ffmpeg7` hardware exports, size targets, GIF/WebP, 3CH snapshots, and evidence ZIPs.
  - `angular-primeng-pwa` — Angular 22 Zoneless/Signals, PrimeNG v22 Aura + Tailwind v4, MapLibre GL JS, NGSW offline shell, Web Share API, and WCAG 2.2 AA.
  - `nestjs-fastify-sqlite-nas` — NestJS 12 + Fastify native `206` streaming (no nginx), Drizzle + `better-sqlite3`, v2 -> v3 auto-migration, MQTT/Web Push, and Synology NAS Docker.
- **Installed Ecosystem Skills** (`.agents/skills/` via `skills.sh`): `angular-developer`, `angular-component`, `angular-best-practices-primeng`, `nestjs-best-practices`, `drizzle-orm-patterns`, `ffmpeg`, and `tailwind-design-system`.

## Fallow Task Matrix

| Task | Command |
| --- | --- |
| Check project & plugin health | `fallow doctor --format json --quiet` |
| Find unused files / exports | `fallow dead-code --format json --quiet` |
| Audit changed code before commit | `fallow audit --base origin/main --format json --quiet` |
| Graph-grounded PR / phase review | `fallow review --base origin/main` |
| Check cycles & boundaries | `fallow architecture --format json --quiet` |
| Complexity hotspots | `fallow health --hotspots --targets --format json --quiet` |
| Security candidates | `fallow security --format json --quiet` |

## Mandatory Verification Commands

### Phase 0 (Current Python v2 + JS)
```bash
node scripts/verify-agentic-invariants.mjs
.venv/bin/python -m ruff check .
.venv/bin/python -m pytest -q
```

### Target v3 (TypeScript Monorepo — Phases 1–5)
```bash
node scripts/verify-agentic-invariants.mjs
fallow audit --base origin/main --format json --quiet
fallow review --base origin/main
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```

## Phase Gate Protocol
After **every** phase, before starting the next phase:
1. Run all invariant, linter, Fallow review/audit, and test checks.
2. Inspect `git status` and `git diff --stat` to confirm zero unintended changes or leftover temp files.
3. Review the implementation for regressions, bugs, and architectural inconsistencies and fix them before proceeding.
