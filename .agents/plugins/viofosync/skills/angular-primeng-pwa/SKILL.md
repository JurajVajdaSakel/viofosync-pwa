---
name: angular-primeng-pwa
description: >-
  Use when building or modifying the ViofoSync v3 Angular 22 PWA frontend
  (`apps/web`) using Standalone/Zoneless/Signals, PrimeNG v22 (Aura theme),
  Tailwind CSS v4, @angular/cdk virtualization/drag-drop, MapLibre GL JS,
  NGSW offline caching, Web Share API, or WCAG 2.2 AA accessibility.
---

# Angular 22 PWA + PrimeNG v22 + Tailwind v4 Skill

## Architecture Conventions
1. **Standalone, Zoneless, OnPush**:
   - Provide `provideZonelessChangeDetection()` at bootstrap; mark every component `changeDetection: ChangeDetectionStrategy.OnPush`.
   - Use `signal()`, `computed()`, `linkedSignal()`, `input()`, `output()`, `model()`, and `inject()`.
   - Use native `@if`, `@for (...; track item.id)`, `@switch`, and `@defer` blocks everywhere.
2. **PrimeNG v22 + Tailwind CSS v4**:
   - Configure PrimeNG with the **Aura** preset and bind CSS variables cleanly to dark/light oklch tokens so PrimeNG `Splitter`, `DataTable`, `Dialog`, `Drawer`, `Toast`, `ContextMenu`, and `Select` match the custom NLE studio timeline chrome.
   - Use CSS layer ordering (`@layer tailwind-base, primeng, tailwind-utilities;`) so Tailwind utility classes override PrimeNG safely without `!important`.
3. **High-Frequency Signals (60fps Media & Progress)**:
   - Never rebuild lists or tables on 4Hz WebSocket `export_progress` / `item_progress` ticks — store progress maps in Signals keyed by job ID so only the single progress bar width/text node updates.
   - Virtualize Downloads Queue, Logs, and large Archive day grids via `@angular/cdk/scrolling`.
4. **Offline-First PWA (`@angular/pwa`)**:
   - Bundle **all** JS/CSS/fonts/icons/MapLibre workers locally — zero `unpkg.com` / CDN references.
   - Configure `ngsw-config.json` to cache the app shell, thumbnails, filmstrips, and static vendor assets while keeping `/api/**` fresh (`freshness` strategy with short timeout) and never caching `/api/auth/**` or `/api/archive/clip/*/video`.
   - Support Web Share API (`navigator.share({ files })` with download fallback) and mobile bottom-sheet navigation.
5. **Accessibility & Viewport**:
   - Never set `maximum-scale=1` or `user-scalable=no`. Apply `touch-action: none` strictly on timeline/map gesture containers.
   - Keyboard shortcuts (Space, I/O, S, C, P, Arrow seek, +/- zoom, `?` help) must skip active `input`/`textarea`/`select` focus.
