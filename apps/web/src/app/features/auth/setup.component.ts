import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { PasswordModule } from 'primeng/password';
import { SelectModule } from 'primeng/select';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import type { ProbeResultDto } from '@viofosync/shared';
import { AuthStore } from '../../core/auth.store';

@Component({
  selector: 'vs-setup',
  imports: [
    FormsModule,
    ButtonModule,
    InputTextModule,
    InputNumberModule,
    PasswordModule,
    SelectModule,
    ToggleSwitchModule,
    MessageModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="min-h-dvh flex items-center justify-center p-4 bg-[var(--vs-bg)]">
      <div class="vs-card w-full max-w-xl p-6 flex flex-col gap-5 shadow-lg">
        <div class="flex items-center gap-3">
          <img src="icons/icon.svg" alt="ViofoSync" class="h-10 w-10" />
          <div>
            <h1 class="text-xl font-semibold">ViofoSync First-Run Setup</h1>
            <p class="text-xs text-[var(--vs-muted)]">Configure dashcam connection, password, and storage defaults</p>
          </div>
        </div>

        @if (error()) {
          <p-message severity="error">{{ error() }}</p-message>
        }

        <form (ngSubmit)="submit()" class="flex flex-col gap-4">
          <div class="grid sm:grid-cols-2 gap-4">
            <div class="flex flex-col gap-1.5 sm:col-span-2">
              <label for="setup-addr" class="text-sm font-medium">Dashcam Address (IP or hostname)</label>
              <div class="flex gap-2">
                <input
                  id="setup-addr"
                  pInputText
                  [(ngModel)]="address"
                  name="address"
                  placeholder="192.168.1.254"
                  class="flex-1"
                />
                <p-button
                  type="button"
                  label="Test"
                  icon="pi pi-wifi"
                  severity="secondary"
                  [loading]="probing()"
                  (onClick)="testConnection()"
                />
              </div>
              @if (probeResult(); as pr) {
                <span class="text-xs" [class]="pr.ok ? 'text-[var(--vs-ok)]' : 'text-[var(--vs-danger)]'">
                  {{ pr.ok ? 'Reachable (' + pr.latency_ms + ' ms)' : pr.error }}
                </span>
              }
            </div>

            <div class="flex flex-col gap-1.5">
              <label for="setup-pw" class="text-sm font-medium">Admin Password (min 8 chars)</label>
              <p-password inputId="setup-pw" [(ngModel)]="password" name="password" [toggleMask]="true" fluid />
            </div>
            <div class="flex flex-col gap-1.5">
              <label for="setup-pw2" class="text-sm font-medium">Confirm Password</label>
              <p-password inputId="setup-pw2" [(ngModel)]="confirm" name="confirm" [feedback]="false" [toggleMask]="true" fluid />
            </div>

            <div class="flex flex-col gap-1.5">
              <label for="setup-scope" class="text-sm font-medium">Primary Sync Scope</label>
              <p-select inputId="setup-scope" [(ngModel)]="scope" name="scope" [options]="scopeOptions" optionLabel="label" optionValue="value" fluid />
            </div>
            <div class="flex flex-col gap-1.5">
              <label for="setup-units" class="text-sm font-medium">Distance Units</label>
              <p-select inputId="setup-units" [(ngModel)]="units" name="units" [options]="unitOptions" optionLabel="label" optionValue="value" fluid />
            </div>

            <div class="flex flex-col gap-1.5">
              <label for="setup-days" class="text-sm font-medium">Retention Max Days (0 = off)</label>
              <p-inputnumber inputId="setup-days" [(ngModel)]="retentionDays" name="retentionDays" [min]="0" [max]="3650" fluid />
            </div>
            <div class="flex flex-col gap-1.5">
              <label for="setup-quota" class="text-sm font-medium">Recordings Quota GiB (0 = FS)</label>
              <p-inputnumber inputId="setup-quota" [(ngModel)]="quotaGb" name="quotaGb" [min]="0" fluid />
            </div>

            <div class="flex items-center gap-2 sm:col-span-2">
              <p-toggleswitch inputId="setup-geo" [(ngModel)]="geocode" name="geocode" />
              <label for="setup-geo" class="text-sm">Enable reverse-geocoding street names</label>
            </div>
          </div>

          <p-button type="submit" label="Complete Setup" icon="pi pi-check" [loading]="busy()" fluid />
        </form>
      </div>
    </div>
  `,
})
export class SetupComponent {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);

  address = '';
  password = '';
  confirm = '';
  scope = 'everything';
  units = 'km';
  retentionDays = 0;
  quotaGb = 0;
  geocode = true;

  readonly busy = signal(false);
  readonly probing = signal(false);
  readonly probeResult = signal<ProbeResultDto | null>(null);
  readonly error = signal<string | null>(null);

  readonly scopeOptions = [
    { label: 'Everything', value: 'everything' },
    { label: 'No parking clips', value: 'no_parking' },
    { label: 'Locked (RO) only', value: 'ro_only' },
    { label: 'Nothing (manual only)', value: 'nothing' },
  ];

  readonly unitOptions = [
    { label: 'Kilometres (km/h)', value: 'km' },
    { label: 'Miles (mph)', value: 'miles' },
  ];

  async testConnection(): Promise<void> {
    if (!this.address.trim()) return;
    this.probing.set(true);
    this.probeResult.set(null);
    try {
      const res = await firstValueFrom(
        this.http.post<ProbeResultDto>('/api/setup/test-dashcam', { address: this.address }),
      );
      this.probeResult.set(res);
    } finally {
      this.probing.set(false);
    }
  }

  async submit(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const res = await firstValueFrom(
        this.http.post<{ ok: boolean; csrf: string }>('/setup', {
          address: this.address,
          password: this.password,
          confirm: this.confirm,
          scope: this.scope,
          units: this.units,
          retention_days: this.retentionDays,
          quota_gb: this.quotaGb,
          geocode: this.geocode,
        }),
      );
      this.auth.markConfigured(res.csrf);
      await this.auth.bootstrap(true);
      await this.router.navigate(['/queue']);
    } catch (err: unknown) {
      this.error.set((err as { error?: { message?: string } })?.error?.message ?? 'Setup failed');
    } finally {
      this.busy.set(false);
    }
  }
}
