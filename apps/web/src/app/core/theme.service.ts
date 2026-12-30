import { Injectable, effect, signal } from '@angular/core';
import type { ThemeMode } from '@viofosync/shared';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly mode = signal<ThemeMode>('dark');
  readonly onlineMapTiles = signal<boolean>(true);
  private readonly systemDark = signal<boolean>(this.readSystemDark());

  constructor() {
    const mq = typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;
    mq?.addEventListener('change', (ev) => this.systemDark.set(ev.matches));

    effect(() => {
      const resolvedDark = this.isDarkActive();
      if (typeof document !== 'undefined') {
        document.documentElement.classList.toggle('dark', resolvedDark);
      }
    });
  }

  private readSystemDark(): boolean {
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  isDarkActive(): boolean {
    const m = this.mode();
    if (m === 'system') return this.systemDark();
    return m === 'dark';
  }

  setMode(mode: ThemeMode): void {
    this.mode.set(mode);
  }

  cycle(): void {
    const next: ThemeMode =
      this.mode() === 'dark' ? 'light' : this.mode() === 'light' ? 'system' : 'dark';
    this.mode.set(next);
  }
}
