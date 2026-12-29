import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import type { CameraVehicleDto } from '@viofosync/shared';
import { AuthStore } from '../core/auth.store';
import { formatBytes } from '../core/format';
import { ThemeService } from '../core/theme.service';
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
          @if (vehicles().length > 0) {
            <div class="flex items-center gap-2" vsTooltip="Active vehicle camera profile">
              <span class="h-2.5 w-2.5 rounded-full shrink-0" [style.background]="vehicles()[0].color"></span>
              <span class="truncate font-medium text-[var(--vs-fg)]">{{ vehicles()[0].name }}</span>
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
        class="md:hidden fixed bottom-0 inset-x-0 flex items-center justify-around border-t border-[var(--vs-border)] bg-[var(--vs-surface)] px-1 py-1.5 z-40"
        aria-label="Mobile navigation"
      >
        @for (item of mobileNavItems; track item.path) {
          <a
            [routerLink]="item.path"
            routerLinkActive="text-[var(--vs-accent)]"
            [vsTooltip]="item.tip"
            class="flex flex-col items-center gap-0.5 px-2 py-1 text-[11px] text-[var(--vs-muted)]"
          >
            <vs-icon [name]="item.icon" [size]="16" />
            <span>{{ item.label }}</span>
          </a>
        }
      </nav>
    </div>
  `,
})
export class ShellComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  readonly auth = inject(AuthStore);
  readonly theme = inject(ThemeService);
  readonly ws = inject(WsProgressService);

  readonly vehicles = signal<CameraVehicleDto[]>([]);

  readonly navItems: readonly NavItem[] = [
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
    { label: 'Archive', path: '/archive', icon: 'video', tip: 'Archive' },
    { label: 'Journeys', path: '/journeys', icon: 'map', tip: 'Journeys' },
    { label: 'Queue', path: '/queue', icon: 'list', tip: 'Queue' },
    { label: 'Camera', path: '/camera', icon: 'camera', tip: 'Camera' },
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

  async ngOnInit(): Promise<void> {
    this.ws.connect();
    try {
      const res = await firstValueFrom(this.http.get<{ cameras: CameraVehicleDto[] }>('/api/cameras'));
      this.vehicles.set(res.cameras);
    } catch {
      // Non-fatal
    }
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
