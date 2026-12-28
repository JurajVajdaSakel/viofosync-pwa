# ViofoSync — Antigravity Workspace Plugin

This workspace plugin packages all ViofoSync AI agent customizations into a single, Git-tracked Antigravity bundle (`.agents/plugins/viofosync/`):

- **`rules/AGENTS.md`**: Always-on Novatek dashcam safety invariants, Synology NAS & Docker compatibility guarantees, Angular 22 PWA + PrimeNG 22 + Tailwind v4 frontend rules, NestJS 12 + Fastify + Drizzle/SQLite + FFmpeg backend rules, and phase-gate discipline.
- **`mcp_config.json`**: Secret-free workspace MCP servers:
  - `angular-cli` (`npx -y @angular/cli mcp`)
  - `fallow` (`fallow-mcp` / `npx -y fallow-mcp`)
- **`hooks.json` + `hooks/`**: Deterministic lifecycle guardrails:
  - `PreToolUse` (`write_file|edit_file`): Blocks edits to `.env` / `.dev.vars`, blocks `bypassSecurityTrust*` in frontend source, blocks external CDN tags (`unpkg.com`, `cdn.jsdelivr.net`, `cdnjs.cloudflare.com`) in HTML, blocks hardcoded secrets in MCP config files, and protects `DESTRUCTIVE_CMDS` entries in `viofosync_lib/_control.py`.
  - `PreToolUse` (`run_command`): Requires explicit confirmation (`force_ask`) for `docker push`, `git push --force` / `-f`, or direct destructive Novatek `cmd=(3010|3011|3013|9317)` HTTP calls.
  - `Stop`: Runs `scripts/verify-agentic-invariants.mjs` whenever relevant files have uncommitted changes.
- **`skills/`**: Progressive-disclosure domain playbooks:
  - `viofo-novatek-protocol` (+ `references/protocol-and-atoms.md`)
  - `multicam-video-ffmpeg` (+ `references/collage-and-ffmpeg.md`)
  - `angular-primeng-pwa`
  - `nestjs-fastify-sqlite-nas`
