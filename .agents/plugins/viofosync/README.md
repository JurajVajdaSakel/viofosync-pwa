# ViofoSync — Antigravity Workspace Plugin

This workspace plugin packages all ViofoSync AI agent customizations into a single, Git-tracked Antigravity bundle (`.agents/plugins/viofosync/`):

- **`rules/AGENTS.md`**: Always-on Novatek dashcam safety invariants, Synology NAS & Docker compatibility guarantees, Angular 22 PWA + Tailwind CSS v4 frontend rules, NestJS 12 + Fastify + `better-sqlite3` + FFmpeg backend rules, and phase-gate discipline.
- **`mcp_config.json`**: Secret-free workspace MCP servers:
  - `angular-cli` (`npx -y @angular/cli mcp`)
  - `fallow` (`fallow-mcp` / `npx -y fallow-mcp`)
- **`hooks.json` + `hooks/`**: Deterministic lifecycle guardrails:
  - `PreToolUse` (`write_file|edit_file`): Blocks edits to `.env` / `.dev.vars`, blocks `bypassSecurityTrust*` in frontend source, blocks external CDN tags (`unpkg.com`, `cdn.jsdelivr.net`, `cdnjs.cloudflare.com`) in HTML, blocks hardcoded secrets in MCP config files, and protects `DESTRUCTIVE_CMDS` entries in `packages/shared/src/novatek.ts`.
  - `PreToolUse` (`run_command`): Requires explicit confirmation (`force_ask`) for `docker push`, `git push --force` / `-f`, or direct destructive Novatek HTTP calls (`DESTRUCTIVE_CMDS`).
  - `Stop`: Runs `scripts/verify-agentic-invariants.mjs` whenever relevant files have uncommitted changes.
- **`skills/`**: Progressive-disclosure domain playbooks:
  - `viofo-novatek-protocol` (+ `references/protocol-and-atoms.md`)
  - `multicam-video-ffmpeg` (+ `references/collage-and-ffmpeg.md`)
  - `angular-tailwind-pwa`
  - `nestjs-fastify-sqlite-nas`
