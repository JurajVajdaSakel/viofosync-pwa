---
name: angular-tailwind-pwa
description: >-
  Use when building or modifying the ViofoSync v3 Angular 22 PWA frontend
  (`apps/web`) using Standalone/Zoneless/Signals, Tailwind CSS v4 + custom
  accessible `vs-*` studio components, @angular/cdk virtualization,
  Lucide icons, MapLibre GL JS v6, NGSW offline caching, Web Share API,
  or WCAG 2.2 AA accessibility.
---

# Angular 22 PWA + Tailwind CSS v4 Skill

## Architecture Conventions
1. **Standalone, Zoneless, OnPush**:
   - Provide `provideZonelessChangeDetection()` at bootstrap; mark every component `changeDetection: ChangeDetectionStrategy.OnPush`.
   - Use `signal()`, `computed()`, `linkedSignal()`, `input()`, `output()`, `model()`, and `inject()`.
   - Use native `@if`, `@for (...; track item.id)`, `@switch`, and `@defer` blocks everywhere.
2. **Tailwind CSS v4 + Custom `vs-*` Studio Components**:
   - Build reusable, accessible studio primitives in `apps/web/src/app/shared/ui/` (`vs-button`, `vs-dialog`, `vs-icon` via `@lucide/angular`, `vs-message`, `vs-password`, `vs-progress`, `vs-tag`, `vs-toggle`, `vs-tooltip`) styled with Tailwind CSS v4 and dark/light CSS custom property tokens (`--vs-*`).
   - Maintain `>= 4.5:1` contrast in both Dark and Light themes.
3. **High-Frequency Signals (60fps Media & Progress)**:
   - Never rebuild lists or tables on 4Hz WebSocket `export_progress` / `item_progress` ticks — store progress maps in Signals keyed by job ID / filename so only the single progress bar width/text node updates.
   - Virtualize Downloads Queue, Logs, and Archive capture lists via `@angular/cdk/scrolling`.
4. **Offline-First PWA (`@angular/pwa`)**:
   - Bundle **all** JS/CSS/fonts/icons/MapLibre workers locally — zero `unpkg.com` / CDN references.
   - Respect `GEOCODE_ENABLED` (`ThemeService.onlineMapTiles`) so offline-only deployments never issue external raster tile requests.
   - Configure `ngsw-config.json` to cache the app shell, thumbnails, filmstrips, and static vendor assets while keeping `/api/**` fresh and never caching `/api/auth/**` or `/api/archive/clip/*/video`.
   - Include local PNG/maskable icons (`icon-192.png`, `icon-512.png`, `apple-touch-icon.png`), Web Share API (with download fallback), and mobile bottom-sheet "More" navigation.
5. **Accessibility & Viewport**:
   - Never set `maximum-scale=1` or `user-scalable=no`. Apply `touch-action: none` strictly on timeline/map gesture containers.
   - Keyboard shortcuts (Space, J/K/L, I/O, S, C, P, M, B, Arrow seek, `,`/`.`, `1`/`2`/`3`, +/- zoom, `?` help) must skip active `input`/`textarea`/`select`/`button`/`a`/`contentEditable` focus and modifier combinations.
