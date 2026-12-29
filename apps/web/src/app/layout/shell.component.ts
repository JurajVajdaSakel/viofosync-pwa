import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { TagModule } from 'primeng/tag';
import type { CameraVehicleDto } from '@viofosync/shared';
import { AuthStore } from '../core/auth.store';
import { ThemeService } from '../core/theme.service';
import { WsProgressService } from '../core/ws-progress.service';
import { formatBytes } from '../core/format';

interface NavItem {
  label: string;
  path: string;
  icon: string;
}

@Component({
  selector: 'vs-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, ButtonModule, TagModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex h-dvh w-full overflow-hidden bg-[var(--vs-bg)] text-[var(--vs-fg)]">
      <!-- Desktop navigation rail -->
      <aside class="hidden md:flex w-56 shrink-0 flex-col border-r border-[var(--vs-border)] bg-[var(--vs-surface)]">
        <div class="flex items-center gap-2.5 px-4 py-4 border-b border-[var(--vs-border)]">
          <img src="icons/icon.svg" alt="ViofoSync" class="h-7 w-7" />
          <div class="min-w-0">
            <div class="font-semibold tracking-tight leading-none">ViofoSync</div>
            <div class="text-xs text-[var(--vs-muted)] truncate mt-0.5">{{ instanceLabel() }}</div>
          </div>
        </div>

        <nav class="flex-1 overflow-y-auto p-2 flex flex-col gap-1" aria-label="Primary navigation">
          @for (item of navItems; track item.path) {
            <a
              [routerLink]="item.path"
              routerLinkActive="bg-[var(--vs-surface-alt)] text-[var(--vs-accent)] font-medium"
              class="flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-[var(--vs-fg)] hover:bg-[var(--vs-surface-alt)] transition-colors"
            >
              <i [class]="item.icon + ' text-base'"></i>
              <span>{{ item.label }}</span>
            </a>
          }
        </nav>

        <div class="p-3 border-t border-[var(--vs-border)] text-xs text-[var(--vs-muted)] flex flex-col gap-2">
          @if (vehicles().length > 0) {
            <div class="flex items-center gap-2">
              <span class="h-2.5 w-2.5 rounded-full shrink-0" [style.background]="vehicles()[0].color"></span>
              <span class="truncate font-medium text-[var(--vs-fg)]">{{ vehicles()[0].name }}</span>
            </div>
          }
          <div class="flex items-center justify-between gap-2">
            <button
              type="button"
              (click)="theme.cycle()"
              class="flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-[var(--vs-surface-alt)] text-[var(--vs-fg)] cursor-pointer"
              [attr.aria-label]="'Theme: ' + theme.mode()"
            >
              <i [class]="themeIcon()"></i>
              <span class="capitalize">{{ theme.mode() }}</span>
            </button>
            <button
              type="button"
              (click)="logout()"
              class="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[var(--vs-surface-alt)] text-[var(--vs-fg)] cursor-pointer"
              aria-label="Sign out"
            >
              <i class="pi pi-sign-out"></i>
            </button>
          </div>
        </div>
      </aside>

      <!-- Main column -->
      <div class="flex min-w-0 flex-1 flex-col">
        <header class="flex items-center justify-between gap-3 border-b border-[var(--vs-border)] bg-[var(--vs-surface)] px-4 py-2.5">
          <div class="flex items-center gap-2 min-w-0">
            <img src="icons/icon.svg" alt="ViofoSync" class="h-6 w-6 md:hidden" />
            <p-tag [severity]="statusSeverity()" [value]="statusLabel()" />
            @if (ws.syncStatus().pending_count > 0) {
              <span class="text-xs text-[var(--vs-muted)] hidden sm:inline">
                {{ ws.syncStatus().pending_count }} pending ({{ pendingSize() }})
              </span>
            }
            @if (ws.syncError(); as err) {
              <span class="text-xs text-[var(--vs-danger)] truncate max-w-xs" [title]="err.message">
                {{ err.message }}
              </span>
            }
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <p-button
              label="Sync Now"
              icon="pi pi-sync"
              size="small"
              [loading]="ws.syncStatus().running"
              (onClick)="triggerSync()"
            />
            <button
              type="button"
              class="md:hidden rounded-lg p-2 hover:bg-[var(--vs-surface-alt)] cursor-pointer"
              (click)="theme.cycle()"
              aria-label="Cycle theme"
            >
              <i [class]="themeIcon()"></i>
            </button>
          </div>
        </header>

        <main class="flex-1 overflow-y-auto p-4 pb-20 md:pb-4">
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
            class="flex flex-col items-center gap-0.5 px-2 py-1 text-[11px] text-[var(--vs-muted)]"
          >
            <i [class]="item.icon + ' text-base'"></i>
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
    { label: 'Archive', path: '/archive', icon: 'pi pi-video' },
    { label: 'Editor', path: '/editor', icon: 'pi pi-sliders-h' },
    { label: 'Exports', path: '/exports', icon: 'pi pi-download' },
    { label: 'Queue', path: '/queue', icon: 'pi pi-list' },
    { label: 'Camera', path: '/camera', icon: 'pi pi-camera' },
    { label: 'Logs', path: '/logs', icon: 'pi pi-file-edit' },
    { label: 'Settings', path: '/settings', icon: 'pi pi-cog' },
  ];

  readonly mobileNavItems: readonly NavItem[] = [
    { label: 'Archive', path: '/archive', icon: 'pi pi-video' },
    { label: 'Queue', path: '/queue', icon: 'pi pi-list' },
    { label: 'Camera', path: '/camera', icon: 'pi pi-camera' },
    { label: 'Logs', path: '/logs', icon: 'pi pi-file-edit' },
    { label: 'Settings', path: '/settings', icon: 'pi pi-cog' },
  ];

  readonly instanceLabel = computed(() => {
    const name = this.auth.setupStatus()?.instance_name;
    return name && name.toLowerCase() !== 'viofosync' ? name : 'v3 Studio';
  });

  readonly pendingSize = computed(() => formatBytes(this.ws.syncStatus().pending_bytes));

  readonly themeIcon = computed(() => {
    const m = this.theme.mode();
    return m === 'dark' ? 'pi pi-moon' : m === 'light' ? 'pi pi-sun' : 'pi pi-desktop';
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
