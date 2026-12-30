import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, HostListener, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../core/auth.store';
import { formatBytes } from '../core/format';
import { ThemeService } from '../core/theme.service';
import { VehiclesStore } from '../core/vehicles.store';
import { WsProgressService } from '../core/ws-progress.service';
import { VsButtonComponent, VsIconComponent, VsTagComponent, VsTooltipDirective, type VsIconName } from '../shared/ui';

interface NavItem {
  label: string;
  path: string;
  icon: VsIconName;
  tip: string;
}

@Component({
  selector: 'vs-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, VsButtonComponent, VsIconComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex h-dvh w-full overflow-hidden bg-[var(--vs-bg)] text-[var(--vs-fg)]">
      <!-- Desktop navigation rail -->
      <aside class="hidden md:flex w-52 shrink-0 flex-col border-r border-[var(--vs-border)] bg-[var(--vs-surface)]">
        <div class="flex items-center gap-2.5 px-4 py-3.5 border-b border-[var(--vs-border)]">
          <img src="icons/icon.svg" alt="ViofoSync" class="h-7 w-7" />
          <div class="min-w-0">
            <div class="font-semibold tracking-tight leading-none text-sm">ViofoSync</div>
            <div class="text-[11px] text-[var(--vs-muted)] truncate mt-0.5">{{ instanceLabel() }}</div>
          </div>
        </div>

        <nav class="flex-1 overflow-y-auto p-2 flex flex-col gap-1" aria-label="Primary navigation">
          @for (item of navItems; track item.path) {
            <a
              [routerLink]="item.path"
              routerLinkActive="bg-[var(--vs-surface-alt)] text-[var(--vs-accent)] font-medium"
              [vsTooltip]="item.tip"
              class="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-[var(--vs-fg)] hover:bg-[var(--vs-surface-alt)] transition-colors"
            >
              <vs-icon [name]="item.icon" [size]="16" />
              <span>{{ item.label }}</span>
            </a>
          }
        </nav>

        <div class="p-3 border-t border-[var(--vs-border)] text-xs text-[var(--vs-muted)] flex flex-col gap-2">
          @if (vehiclesStore.activeVehicle(); as active) {
            <div class="flex items-center justify-between gap-2" vsTooltip="Active vehicle camera profile">
              <div class="flex items-center gap-2 min-w-0">
                <span class="h-2.5 w-2.5 rounded-full shrink-0" [style.background]="active.color"></span>
                <span class="truncate font-medium text-[var(--vs-fg)]">{{ active.name }}</span>
              </div>
              @if (vehiclesStore.vehicles().length > 1) {
                <span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--vs-surface-alt)] text-[var(--vs-muted)] shrink-0">
                  {{ vehiclesStore.vehicles().length }} cars
                </span>
              }
            </div>
          }
          <div class="flex items-center justify-between gap-2">
            <button
              type="button"
              (click)="theme.cycle()"
              class="flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-[var(--vs-surface-alt)] text-[var(--vs-fg)] cursor-pointer"
              [vsTooltip]="'Switch color theme (current: ' + theme.mode() + ')'"
              [attr.aria-label]="'Theme: ' + theme.mode()"
            >
              <vs-icon [name]="themeIcon()" [size]="14" />
              <span class="capitalize">{{ theme.mode() }}</span>
            </button>
            <button
              type="button"
              (click)="logout()"
              class="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[var(--vs-surface-alt)] text-[var(--vs-fg)] cursor-pointer"
              vsTooltip="Sign out of ViofoSync"
              aria-label="Sign out"
            >
              <vs-icon name="sign-out" [size]="14" />
            </button>
          </div>
        </div>
      </aside>

      <!-- Main column -->
      <div class="flex min-w-0 flex-1 flex-col">
        <header class="flex items-center justify-between gap-3 border-b border-[var(--vs-border)] bg-[var(--vs-surface)] px-4 py-2 shrink-0">
          <div class="flex items-center gap-2 min-w-0">
            <img src="icons/icon.svg" alt="ViofoSync" class="h-6 w-6 md:hidden" />
            <vs-tag [severity]="statusSeverity()" [value]="statusLabel()" tooltip="Dashcam connection & sync worker status" />
            @if (ws.syncStatus().pending_count > 0) {
              <span class="text-xs text-[var(--vs-muted)] hidden sm:inline whitespace-nowrap">
                {{ ws.syncStatus().pending_count }} pending ({{ pendingSize() }})
              </span>
            }
            @if (ws.syncError(); as err) {
              <span class="text-xs text-[var(--vs-danger)] truncate max-w-xs" [vsTooltip]="err.message">
                {{ err.message }}
              </span>
            }
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <vs-button
              label="Sync Now"
              icon="sync"
              size="sm"
              [loading]="ws.syncStatus().running"
              tooltip="Start an immediate dashcam scan and download cycle"
              (clicked)="triggerSync()"
            />
            <button
              type="button"
              class="md:hidden rounded-lg p-2 hover:bg-[var(--vs-surface-alt)] cursor-pointer"
              (click)="theme.cycle()"
              vsTooltip="Cycle color theme"
              aria-label="Cycle theme"
            >
              <vs-icon [name]="themeIcon()" [size]="15" />
            </button>
          </div>
        </header>

        <main class="flex-1 min-h-0 overflow-y-auto p-3 md:p-4 pb-20 md:pb-4">
          <router-outlet />
        </main>
      </div>

      <!-- Mobile bottom navigation -->
      <nav
        class="md:hidden fixed bottom-0 inset-x-0 flex items-center justify-around border-t border-[var(--vs-border)] bg-[var(--vs-surface)] px-1 py-1 z-40"
        aria-label="Mobile navigation"
      >
        @for (item of mobileNavItems; track item.path) {
          <a
            [routerLink]="item.path"
            routerLinkActive="text-[var(--vs-accent)]"
            [vsTooltip]="item.tip"
            class="flex flex-col items-center justify-center gap-0.5 min-w-[44px] min-h-[44px] px-2 py-1 text-[11px] text-[var(--vs-muted)]"
          >
            <vs-icon [name]="item.icon" [size]="17" />
            <span>{{ item.label }}</span>
          </a>
        }
        <button
          type="button"
          (click)="moreOpen.set(true)"
          aria-label="More navigation options"
          [attr.aria-expanded]="moreOpen()"
          class="flex flex-col items-center justify-center gap-0.5 min-w-[44px] min-h-[44px] px-2 py-1 text-[11px] text-[var(--vs-muted)] cursor-pointer"
        >
          <vs-icon name="grid" [size]="17" />
          <span>More</span>
        </button>
      </nav>

      @if (moreOpen()) {
        <div
          class="md:hidden fixed inset-0 z-50 flex flex-col justify-end bg-black/60 backdrop-blur-xs"
          (click)="moreOpen.set(false)"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="More navigation"
            class="bg-[var(--vs-surface)] border-t border-[var(--vs-border)] rounded-t-2xl p-4 pb-6 flex flex-col gap-3"
            (click)="$event.stopPropagation()"
          >
            <div class="flex items-center justify-between">
              <span class="text-sm font-semibold">More</span>
              <button
                type="button"
                (click)="moreOpen.set(false)"
                aria-label="Close menu"
                class="p-2 rounded-lg hover:bg-[var(--vs-surface-alt)] cursor-pointer"
              >
                <vs-icon name="close" [size]="16" />
              </button>
            </div>
            <div class="grid grid-cols-2 gap-2">
              @for (item of mobileMoreItems; track item.path) {
                <a
                  [routerLink]="item.path"
                  (click)="moreOpen.set(false)"
                  routerLinkActive="border-[var(--vs-accent)] text-[var(--vs-accent)]"
                  class="flex items-center gap-2.5 rounded-xl border border-[var(--vs-border)] bg-[var(--vs-surface-alt)] px-3 py-3 text-sm"
                >
                  <vs-icon [name]="item.icon" [size]="16" />
                  <span>{{ item.label }}</span>
                </a>
              }
            </div>
            <div class="border-t border-[var(--vs-border)] pt-3 flex items-center justify-between gap-2 text-xs">
              @if (vehiclesStore.activeVehicle(); as active) {
                <div class="flex items-center gap-2 min-w-0">
                  <span class="h-2.5 w-2.5 rounded-full shrink-0" [style.background]="active.color"></span>
                  <span class="truncate font-medium">{{ active.name }}</span>
                </div>
              } @else {
                <span></span>
              }
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  (click)="theme.cycle()"
                  class="flex items-center gap-1.5 rounded-lg border border-[var(--vs-border)] px-3 py-2 cursor-pointer"
                >
                  <vs-icon [name]="themeIcon()" [size]="14" />
                  <span class="capitalize">{{ theme.mode() }}</span>
                </button>
                <button
                  type="button"
                  (click)="moreOpen.set(false); logout()"
                  class="flex items-center gap-1.5 rounded-lg border border-[var(--vs-danger)]/40 text-[var(--vs-danger)] px-3 py-2 cursor-pointer"
                >
                  <vs-icon name="sign-out" [size]="14" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      }
    </div>
  `,
})
export class ShellComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  readonly auth = inject(AuthStore);
  readonly theme = inject(ThemeService);
  readonly vehiclesStore = inject(VehiclesStore);
  readonly ws = inject(WsProgressService);

  readonly moreOpen = signal(false);

  readonly navItems: readonly NavItem[] = [
    { label: 'Dashboard', path: '/dashboard', icon: 'dashboard', tip: 'Overview of dashcam status, recent journeys, incidents, storage, and exports' },
    { label: 'Archive', path: '/archive', icon: 'video', tip: 'Browse archived days, journeys, maps, and 3-channel playback' },
    { label: 'Journeys', path: '/journeys', icon: 'map', tip: 'Browse all GPS driving journeys and watch their videos' },
    { label: 'Editor', path: '/editor', icon: 'sliders', tip: 'Open Studio NLE multi-track timeline editor & compositor' },
    { label: 'Exports', path: '/exports', icon: 'download', tip: 'Monitor exports, download clips, and manage share links' },
    { label: 'Queue', path: '/queue', icon: 'list', tip: 'Inspect dashcam download queue and import footage manually' },
    { label: 'Camera', path: '/camera', icon: 'camera', tip: 'Manage vehicle profiles, viewfinder, GPS, and camera settings' },
    { label: 'Logs', path: '/logs', icon: 'file-edit', tip: 'View live backend and sync logs' },
    { label: 'Settings', path: '/settings', icon: 'cog', tip: 'Configure connections, locations, storage, MQTT, and security' },
  ];

  readonly mobileNavItems: readonly NavItem[] = [
    { label: 'Dashboard', path: '/dashboard', icon: 'dashboard', tip: 'Dashboard' },
    { label: 'Archive', path: '/archive', icon: 'video', tip: 'Archive' },
    { label: 'Journeys', path: '/journeys', icon: 'map', tip: 'Journeys' },
    { label: 'Queue', path: '/queue', icon: 'list', tip: 'Queue' },
  ];

  readonly mobileMoreItems: readonly NavItem[] = [
    { label: 'Camera', path: '/camera', icon: 'camera', tip: 'Camera' },
    { label: 'Editor', path: '/editor', icon: 'sliders', tip: 'Editor' },
    { label: 'Exports', path: '/exports', icon: 'download', tip: 'Exports' },
    { label: 'Logs', path: '/logs', icon: 'file-edit', tip: 'Logs' },
    { label: 'Settings', path: '/settings', icon: 'cog', tip: 'Settings' },
  ];

  readonly instanceLabel = computed(() => {
    const name = this.auth.setupStatus()?.instance_name;
    return name && name.toLowerCase() !== 'viofosync' ? name : 'v3 Studio';
  });

  readonly pendingSize = computed(() => formatBytes(this.ws.syncStatus().pending_bytes));

  readonly themeIcon = computed<VsIconName>(() => {
    const m = this.theme.mode();
    return m === 'dark' ? 'moon' : m === 'light' ? 'sun' : 'desktop';
  });

  readonly statusLabel = computed(() => {
    const s = this.ws.syncStatus();
    if (s.running) return s.phase || 'Syncing';
    if (s.dashcam_online === true) return `Online (${s.source ?? 'primary'})`;
    if (s.dashcam_online === false) return 'Offline';
    return 'Idle';
  });

  readonly statusSeverity = computed<'success' | 'info' | 'warn' | 'danger' | 'secondary'>(() => {
    const s = this.ws.syncStatus();
    if (s.error) return 'danger';
    if (s.running) return 'info';
    if (s.dashcam_online === true) return 'success';
    if (s.dashcam_online === false) return 'warn';
    return 'secondary';
  });

  @HostListener('window:keydown.escape')
  onEscape(): void {
    if (this.moreOpen()) this.moreOpen.set(false);
  }

  async ngOnInit(): Promise<void> {
    this.ws.connect();
    void this.vehiclesStore.load();
  }

  ngOnDestroy(): void {
    this.ws.disconnect();
  }

  async triggerSync(): Promise<void> {
    try {
      await firstValueFrom(this.http.post('/api/sync/trigger', {}));
    } catch {
      // Handled via WS status
    }
  }

  async logout(): Promise<void> {
    await this.auth.logout();
    await this.router.navigate(['/login']);
  }
}
