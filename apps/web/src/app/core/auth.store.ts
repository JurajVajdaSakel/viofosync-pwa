import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthMeDto, LoginResponseDto, SetupStatusDto } from '@viofosync/shared';
import { ThemeService } from './theme.service';

@Injectable({ providedIn: 'root' })
export class AuthStore {
  private readonly http = inject(HttpClient);
  private readonly theme = inject(ThemeService);

  readonly user = signal<AuthMeDto | null>(null);
  readonly setupStatus = signal<SetupStatusDto | null>(null);
  readonly csrfToken = signal<string | null>(null);
  readonly initialized = signal(false);

  // Called via inject(AuthStore) in app.routes.ts
  // fallow-ignore-next-line unused-class-member
  readonly isAuthenticated = computed(() => this.user() !== null);
  // Called via inject(AuthStore) in app.routes.ts
  // fallow-ignore-next-line unused-class-member
  readonly isUnconfigured = computed(() => this.setupStatus()?.unconfigured === true);

  async bootstrap(force = false): Promise<void> {
    if (this.initialized() && !force) return;
    try {
      const setup = await firstValueFrom(this.http.get<SetupStatusDto>('/api/setup/status'));
      this.setupStatus.set(setup);
      this.theme.setMode(setup.theme);
      if (setup.geocode_enabled !== undefined) {
        this.theme.onlineMapTiles.set(setup.geocode_enabled);
      }
      if (setup.unconfigured) {
        this.initialized.set(true);
        return;
      }
      const me = await firstValueFrom(this.http.get<AuthMeDto>('/api/auth/me'));
      this.user.set(me);
      await this.refreshCsrf();
    } catch {
      this.user.set(null);
    } finally {
      this.initialized.set(true);
    }
  }

  async login(password: string): Promise<boolean> {
    const res = await firstValueFrom(
      this.http.post<LoginResponseDto>('/api/auth/login', { password }),
    );
    this.csrfToken.set(res.csrf);
    const me = await firstValueFrom(this.http.get<AuthMeDto>('/api/auth/me'));
    this.user.set(me);
    return res.ok;
  }

  async logout(): Promise<void> {
    try {
      await firstValueFrom(this.http.post('/api/auth/logout', {}));
    } finally {
      this.user.set(null);
      this.csrfToken.set(null);
      if (typeof caches !== 'undefined') {
        try {
          const names = await caches.keys();
          for (const name of names) {
            const cache = await caches.open(name);
            const keys = await cache.keys();
            await Promise.all(
              keys
                .filter((req) => {
                  try {
                    return new URL(req.url).pathname.startsWith('/api/');
                  } catch {
                    return false;
                  }
                })
                .map((req) => cache.delete(req)),
            );
          }
        } catch {
          // Non-fatal: cache storage unavailable
        }
      }
    }
  }

  async refreshCsrf(): Promise<string> {
    const res = await firstValueFrom(this.http.get<{ csrf: string }>('/api/auth/csrf'));
    this.csrfToken.set(res.csrf);
    return res.csrf;
  }

  markConfigured(csrf: string): void {
    this.setupStatus.update((s) => (s ? { ...s, unconfigured: false } : null));
    this.csrfToken.set(csrf);
  }

  clearSession(): void {
    this.user.set(null);
    this.csrfToken.set(null);
  }
}
