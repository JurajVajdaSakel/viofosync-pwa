import { HttpClient } from '@angular/common/http';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Map as MapLibreMap, type GeoJSONSource } from 'maplibre-gl';
import { ButtonModule } from 'primeng/button';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { PasswordModule } from 'primeng/password';
import { ProgressBarModule } from 'primeng/progressbar';
import { SelectModule } from 'primeng/select';
import { TabsModule } from 'primeng/tabs';
import { TagModule } from 'primeng/tag';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import type {
  LocationPlace,
  MqttStatusDto,
  ProbeResultDto,
  ScopePreviewDto,
  SettingsResponseDto,
  StorageUsageDto,
} from '@viofosync/shared';
import { AuthStore } from '../../core/auth.store';
import { formatBytes } from '../../core/format';
import { buildMapStyle, circlePolygonGeoJson, type GeoJsonFeatureCollection } from '../../core/map-style';
import { ThemeService } from '../../core/theme.service';
import { SettingsAlertsComponent } from './settings-alerts.component';

function httpErrorMessage(err: unknown, fallback: string): string {
  return (err as { error?: { message?: string } })?.error?.message ?? fallback;
}

function cloneLocations(raw: unknown): LocationPlace[] {
  return ((raw as LocationPlace[] | undefined) ?? []).map((l) => ({ ...l }));
}

function syncLocationMapLayer(map: MapLibreMap, locs: LocationPlace[]): void {
  const fc: GeoJsonFeatureCollection = {
    type: 'FeatureCollection',
    features: locs.map((l) => circlePolygonGeoJson(l.lat, l.lon, l.radius_m)),
  };
  const src = map.getSource('locs') as GeoJSONSource | undefined;
  if (src) src.setData(fc);
  else {
    map.addSource('locs', { type: 'geojson', data: fc });
    map.addLayer({ id: 'locs-fill', type: 'fill', source: 'locs', paint: { 'fill-color': '#22c55e', 'fill-opacity': 0.25 } });
    map.addLayer({ id: 'locs-line', type: 'line', source: 'locs', paint: { 'line-color': '#22c55e', 'line-width': 2 } });
  }
  if (locs.length > 0) map.flyTo({ center: [locs[0].lon, locs[0].lat], zoom: 13 });
}

@Component({
  selector: 'vs-settings',
  imports: [
    FormsModule,
    ButtonModule,
    InputTextModule,
    InputNumberModule,
    PasswordModule,
    ProgressBarModule,
    SelectModule,
    TabsModule,
    TagModule,
    ToggleSwitchModule,
    MessageModule,
    SettingsAlertsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-5xl mx-auto flex flex-col gap-4">
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-xl font-semibold">Settings</h1>
          <p class="text-xs text-[var(--vs-muted)]">Connections, locations, storage retention, MQTT, and security</p>
        </div>
        <p-button label="Save Changes" icon="pi pi-save" [loading]="saving()" (onClick)="save()" />
      </div>

      @if (notice()) {
        <p-message [severity]="noticeSeverity()">{{ notice() }}</p-message>
      }

      <p-tabs value="0">
        <p-tablist>
          <p-tab value="0">Connections</p-tab>
          <p-tab value="1">Locations</p-tab>
          <p-tab value="2">Storage</p-tab>
          <p-tab value="3">Preferences</p-tab>
          <p-tab value="4">MQTT</p-tab>
          <p-tab value="5">Security</p-tab>
        </p-tablist>

        <p-tabpanels>
          <!-- Connections -->
          <p-tabpanel value="0">
            <div class="grid md:grid-cols-2 gap-4 pt-3">
              <div class="vs-card p-4 flex flex-col gap-3">
                <h2 class="text-sm font-semibold">Primary Connection</h2>
                <div class="flex gap-2">
                  <input pInputText [(ngModel)]="form['ADDRESS']" placeholder="192.168.1.254" class="flex-1" />
                  <p-button label="Test" severity="secondary" size="small" (onClick)="probe(form['ADDRESS'])" />
                </div>
                <p-select [(ngModel)]="form['PRIMARY_SCOPE']" [options]="scopeOptions" optionLabel="label" optionValue="value" (ngModelChange)="loadScopePreview()" fluid />
                <div class="flex items-center gap-2 text-sm">
                  <p-toggleswitch [(ngModel)]="form['PRIMARY_GPS_TRIAGE']" />
                  <span>GPS Triage (geofence skip &amp; braking priority)</span>
                </div>
                @if (scopePreview(); as sp) {
                  <span class="text-xs text-[var(--vs-muted)]">
                    Would download {{ sp.would_download }}, hold {{ sp.would_hold }}, strand {{ sp.would_strand }}.
                  </span>
                }
              </div>

              <div class="vs-card p-4 flex flex-col gap-3">
                <h2 class="text-sm font-semibold">Alternative / Fallback</h2>
                <div class="flex gap-2">
                  <input pInputText [(ngModel)]="form['ADDRESS_FALLBACK']" placeholder="optional backup IP/host" class="flex-1" />
                  <p-button label="Test" severity="secondary" size="small" (onClick)="probe(form['ADDRESS_FALLBACK'])" />
                </div>
                <p-select [(ngModel)]="form['ALTERNATIVE_SCOPE']" [options]="scopeOptions" optionLabel="label" optionValue="value" (ngModelChange)="loadScopePreview()" fluid />
                <div class="flex items-center gap-2 text-sm">
                  <p-toggleswitch [(ngModel)]="form['ALTERNATIVE_GPS_TRIAGE']" />
                  <span>GPS Triage on alternative link</span>
                </div>
                @if (probeStatus()) {
                  <span class="text-xs text-[var(--vs-muted)]">{{ probeStatus() }}</span>
                }
              </div>
            </div>
          </p-tabpanel>

          <!-- Locations -->
          <p-tabpanel value="1">
            <div class="flex flex-col gap-3 pt-3">
              <div #locMap class="vs-gesture-surface h-56 w-full rounded-lg border border-[var(--vs-border)] overflow-hidden"></div>
              <div class="flex flex-col gap-2">
                @for (loc of locations(); track $index) {
                  <div class="vs-surface-alt rounded-lg p-3 grid sm:grid-cols-6 gap-2 items-center text-xs">
                    <input pInputText [(ngModel)]="loc.name" placeholder="Name" class="sm:col-span-1" />
                    <p-inputnumber [(ngModel)]="loc.lat" [min]="-90" [max]="90" [minFractionDigits]="4" [maxFractionDigits]="6" fluid />
                    <p-inputnumber [(ngModel)]="loc.lon" [min]="-180" [max]="180" [minFractionDigits]="4" [maxFractionDigits]="6" fluid />
                    <p-inputnumber [(ngModel)]="loc.radius_m" [min]="5" [max]="500" suffix=" m" fluid />
                    <div class="flex items-center gap-2">
                      <p-toggleswitch [(ngModel)]="loc.exclude_recordings" />
                      <span>Exclude</span>
                    </div>
                    <div class="flex items-center justify-end gap-1">
                      <p-tag [severity]="loc.is_home ? 'success' : 'secondary'" [value]="loc.is_home ? 'Home' : 'Place'" (click)="setHome($index)" class="cursor-pointer" />
                      <p-button icon="pi pi-trash" severity="danger" size="small" [text]="true" (onClick)="removeLocation($index)" />
                    </div>
                  </div>
                }
              </div>
              <p-button label="Add Location" icon="pi pi-plus" size="small" severity="secondary" (onClick)="addLocation()" />
            </div>
          </p-tabpanel>

          <!-- Storage -->
          <p-tabpanel value="2">
            <div class="vs-card p-4 flex flex-col gap-4 mt-3">
              @if (storage(); as st) {
                <div class="flex items-center justify-between text-sm">
                  <span>Mode: <strong class="capitalize">{{ st.mode }}</strong></span>
                  <span>{{ formatBytes(st.used_bytes) }} / {{ formatBytes(st.total_bytes) }} ({{ st.used_pct ?? 0 }}%)</span>
                </div>
                <p-progressbar [value]="st.used_pct ?? 0" />
              }
              <div class="grid sm:grid-cols-3 gap-3">
                <div class="flex flex-col gap-1">
                  <label class="text-xs text-[var(--vs-muted)]">Max Days (0 = off)</label>
                  <p-inputnumber [(ngModel)]="form['RETENTION_MAX_DAYS']" [min]="0" [max]="3650" fluid />
                </div>
                <div class="flex flex-col gap-1">
                  <label class="text-xs text-[var(--vs-muted)]">Disk Limit % (0 = off)</label>
                  <p-inputnumber [(ngModel)]="form['RETENTION_DISK_PCT']" [min]="0" [max]="99" fluid />
                </div>
                <div class="flex flex-col gap-1">
                  <label class="text-xs text-[var(--vs-muted)]">Quota GiB (0 = FS)</label>
                  <p-inputnumber [(ngModel)]="form['RECORDINGS_QUOTA_GB']" [min]="0" fluid />
                </div>
              </div>
              <div class="flex items-center gap-2 text-sm">
                <p-toggleswitch [(ngModel)]="form['RETENTION_PROTECT_RO']" />
                <span>Protect locked (RO) recordings from retention eviction</span>
              </div>
            </div>
          </p-tabpanel>

          <!-- Preferences -->
          <p-tabpanel value="3">
            <div class="vs-card p-4 grid sm:grid-cols-2 gap-4 mt-3">
              <div class="flex flex-col gap-1">
                <label class="text-xs text-[var(--vs-muted)]">Instance Name</label>
                <input pInputText [(ngModel)]="form['INSTANCE_NAME']" />
              </div>
              <div class="flex flex-col gap-1">
                <label class="text-xs text-[var(--vs-muted)]">Theme</label>
                <p-select [(ngModel)]="form['THEME']" [options]="themeOptions" optionLabel="label" optionValue="value" (ngModelChange)="theme.setMode($event)" fluid />
              </div>
              <div class="flex flex-col gap-1">
                <label class="text-xs text-[var(--vs-muted)]">Archive Grouping</label>
                <p-select [(ngModel)]="form['GROUPING']" [options]="groupingOptions" optionLabel="label" optionValue="value" fluid />
              </div>
              <div class="flex flex-col gap-1">
                <label class="text-xs text-[var(--vs-muted)]">Export Encoder</label>
                <p-select [(ngModel)]="form['EXPORT_ENCODER']" [options]="encoderOptions" optionLabel="label" optionValue="value" fluid />
              </div>
              <div class="flex flex-col gap-1">
                <label class="text-xs text-[var(--vs-muted)]">Distance Units</label>
                <p-select [(ngModel)]="form['DISTANCE_UNITS']" [options]="unitOptions" optionLabel="label" optionValue="value" fluid />
              </div>
              <div class="flex flex-col gap-1">
                <label class="text-xs text-[var(--vs-muted)]">Nominatim Email</label>
                <input pInputText [(ngModel)]="form['NOMINATIM_EMAIL']" placeholder="optional" />
              </div>
            </div>
          </p-tabpanel>

          <!-- MQTT -->
          <p-tabpanel value="4">
            <div class="vs-card p-4 flex flex-col gap-3 mt-3">
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-2 text-sm">
                  <p-toggleswitch [(ngModel)]="form['MQTT_ENABLED']" />
                  <span>Enable Home Assistant MQTT</span>
                </div>
                <p-tag severity="secondary" [value]="mqttStatus()?.state ?? 'idle'" />
              </div>
              <div class="grid sm:grid-cols-3 gap-3">
                <input pInputText [(ngModel)]="form['MQTT_HOST']" placeholder="broker.local" class="sm:col-span-2" />
                <p-inputnumber [(ngModel)]="form['MQTT_PORT']" [min]="1" [max]="65535" fluid />
              </div>
              <div class="grid sm:grid-cols-2 gap-3">
                <input pInputText [(ngModel)]="form['MQTT_USERNAME']" placeholder="Username" />
                <p-password [(ngModel)]="form['MQTT_PASSWORD']" [feedback]="false" [toggleMask]="true" placeholder="Password" fluid />
              </div>
              <div class="flex items-center gap-2">
                <p-button label="Test Connection" icon="pi pi-bolt" size="small" severity="secondary" (onClick)="testMqtt()" />
                @if (mqttTestMsg()) {
                  <span class="text-xs text-[var(--vs-muted)]">{{ mqttTestMsg() }}</span>
                }
              </div>

              <vs-settings-alerts [(webhookUrl)]="form['WEBHOOK_URL']" />
            </div>
          </p-tabpanel>

          <!-- Security -->
          <p-tabpanel value="5">
            <div class="flex flex-col gap-4 pt-3">
              <div class="vs-card p-4 flex flex-col gap-3">
                <h2 class="text-sm font-semibold">Change Password</h2>
                <div class="grid sm:grid-cols-2 gap-3">
                  <p-password [(ngModel)]="curPassword" [feedback]="false" [toggleMask]="true" placeholder="Current password" fluid />
                  <p-password [(ngModel)]="newPassword" [toggleMask]="true" placeholder="New password (min 8 chars)" fluid />
                </div>
                <p-button label="Update Password" icon="pi pi-key" size="small" (onClick)="changePassword()" />
              </div>

              <div class="vs-card p-4 flex flex-wrap items-center gap-3">
                <p-button label="Rotate Session Secret" icon="pi pi-shield" severity="danger" size="small" (onClick)="rotateSecret()" />
                <p-button label="Download Debug Bundle" icon="pi pi-file-export" severity="secondary" size="small" (onClick)="downloadDebug()" />
                <p-button label="Restart Container" icon="pi pi-power-off" severity="warn" size="small" (onClick)="restart()" />
              </div>
            </div>
          </p-tabpanel>
        </p-tabpanels>
      </p-tabs>
    </div>
  `,
})
export class SettingsComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  readonly theme = inject(ThemeService);

  @ViewChild('locMap') locMapRef?: ElementRef<HTMLDivElement>;
  private map: MapLibreMap | null = null;

  form: Record<string, any> = {};
  readonly locations = signal<LocationPlace[]>([]);
  readonly storage = signal<StorageUsageDto | null>(null);
  readonly mqttStatus = signal<MqttStatusDto | null>(null);
  readonly scopePreview = signal<ScopePreviewDto | null>(null);
  readonly probeStatus = signal<string | null>(null);
  readonly mqttTestMsg = signal<string | null>(null);
  readonly saving = signal(false);
  readonly notice = signal<string | null>(null);
  readonly noticeSeverity = signal<'success' | 'error' | 'info'>('info');

  curPassword = '';
  newPassword = '';
  readonly formatBytes = formatBytes;

  readonly scopeOptions = [
    { label: 'Everything', value: 'everything' },
    { label: 'No parking', value: 'no_parking' },
    { label: 'RO only', value: 'ro_only' },
    { label: 'Nothing', value: 'nothing' },
  ];
  readonly themeOptions = [
    { label: 'Dark', value: 'dark' },
    { label: 'Light', value: 'light' },
    { label: 'System', value: 'system' },
  ];
  readonly groupingOptions = [
    { label: 'Daily', value: 'daily' },
    { label: 'Weekly', value: 'weekly' },
    { label: 'Monthly', value: 'monthly' },
    { label: 'Yearly', value: 'yearly' },
    { label: 'None', value: 'none' },
  ];
  readonly encoderOptions = [
    { label: 'Auto', value: 'auto' },
    { label: 'Software (x264)', value: 'software' },
    { label: 'Intel QSV', value: 'qsv' },
    { label: 'VAAPI', value: 'vaapi' },
    { label: 'NVENC', value: 'nvenc' },
    { label: 'VideoToolbox', value: 'videotoolbox' },
  ];
  readonly unitOptions = [
    { label: 'Kilometres', value: 'km' },
    { label: 'Miles', value: 'miles' },
  ];

  async ngOnInit(): Promise<void> {
    const [settings, storage, mqtt] = await Promise.all([
      firstValueFrom(this.http.get<SettingsResponseDto>('/api/settings')),
      firstValueFrom(this.http.get<StorageUsageDto>('/api/storage/usage')),
      firstValueFrom(this.http.get<MqttStatusDto>('/api/mqtt/status')),
    ]);
    this.form = { ...settings.editable };
    this.locations.set(cloneLocations(settings.editable['LOCATIONS']));
    this.storage.set(storage);
    this.mqttStatus.set(mqtt);
    await this.loadScopePreview();
    this.renderLocations();
  }

  ngAfterViewInit(): void {
    if (!this.locMapRef?.nativeElement) return;
    try {
      this.map = new MapLibreMap({
        container: this.locMapRef.nativeElement,
        style: buildMapStyle(this.theme.isDarkActive(), true),
        center: [-79.38, 43.65],
        zoom: 11,
      });
      this.map.on('load', () => this.renderLocations());
    } catch {
      // Headless / no WebGL
    }
  }

  ngOnDestroy(): void {
    this.map?.remove();
    this.map = null;
  }

  private renderLocations(): void {
    if (!this.map?.isStyleLoaded()) return;
    syncLocationMapLayer(this.map, this.locations());
  }

  async loadScopePreview(): Promise<void> {
    if (!this.form['PRIMARY_SCOPE']) return;
    try {
      this.scopePreview.set(
        await firstValueFrom(
          this.http.get<ScopePreviewDto>('/api/queue/scope-preview', {
            params: {
              scope: this.form['PRIMARY_SCOPE'],
              ...(this.form['ADDRESS_FALLBACK'] ? { other_scope: this.form['ALTERNATIVE_SCOPE'] } : {}),
            },
          }),
        ),
      );
    } catch {
      // Non-fatal
    }
  }

  async save(): Promise<void> {
    this.saving.set(true);
    try {
      const payload = { ...this.form, LOCATIONS: this.locations() };
      const res = await firstValueFrom(this.http.put<SettingsResponseDto>('/api/settings', payload));
      this.form = { ...res.editable };
      this.locations.set(cloneLocations(res.editable['LOCATIONS']));
      this.noticeSeverity.set('success');
      this.notice.set(
        res.restart_required_keys.length > 0
          ? `Saved. Restart required for: ${res.restart_required_keys.join(', ')}`
          : 'Settings saved.',
      );
      this.renderLocations();
    } catch (err: unknown) {
      this.noticeSeverity.set('error');
      this.notice.set(httpErrorMessage(err, 'Save failed'));
    } finally {
      this.saving.set(false);
    }
  }

  async probe(address: string): Promise<void> {
    if (!address) return;
    const res = await firstValueFrom(
      this.http.post<ProbeResultDto>('/api/settings/test-dashcam', { address }),
    );
    this.probeStatus.set(res.ok ? `Reachable in ${res.latency_ms} ms` : res.error ?? 'Unreachable');
  }

  addLocation(): void {
    this.locations.update((prev) => [
      ...prev,
      { name: 'Place', lat: 43.65, lon: -79.38, radius_m: 30, exclude_recordings: false, is_home: prev.length === 0 },
    ]);
    this.renderLocations();
  }

  removeLocation(idx: number): void {
    this.locations.update((prev) => prev.filter((_, i) => i !== idx));
    this.renderLocations();
  }

  setHome(idx: number): void {
    this.locations.update((prev) => prev.map((l, i) => ({ ...l, is_home: i === idx })));
  }

  async testMqtt(): Promise<void> {
    try {
      const res = await firstValueFrom(
        this.http.post<{ ok: boolean; detail: string }>('/api/mqtt/test', {
          host: this.form['MQTT_HOST'],
          port: this.form['MQTT_PORT'],
          username: this.form['MQTT_USERNAME'],
          password: this.form['MQTT_PASSWORD'],
          tls: this.form['MQTT_TLS'],
          client_id: this.form['MQTT_CLIENT_ID'],
        }),
      );
      this.mqttTestMsg.set(res.detail);
    } catch (err: unknown) {
      this.mqttTestMsg.set(httpErrorMessage(err, 'Test failed'));
    }
  }

  async changePassword(): Promise<void> {
    try {
      await firstValueFrom(
        this.http.post('/api/settings/password', {
          current: this.curPassword,
          new_password: this.newPassword,
        }),
      );
      this.curPassword = '';
      this.newPassword = '';
      this.noticeSeverity.set('success');
      this.notice.set('Password updated.');
    } catch (err: unknown) {
      this.noticeSeverity.set('error');
      this.notice.set(httpErrorMessage(err, 'Password change failed'));
    }
  }

  async rotateSecret(): Promise<void> {
    if (!window.confirm('Rotate SESSION_SECRET? Every signed-in browser will be signed out immediately.')) return;
    await firstValueFrom(this.http.post('/api/settings/rotate-secret', {}));
    this.auth.clearSession();
    await this.router.navigate(['/login']);
  }

  downloadDebug(): void {
    window.open('/api/debug-bundle', '_blank', 'noopener');
  }

  async restart(): Promise<void> {
    if (!window.confirm('Restart the ViofoSync service now?')) return;
    await firstValueFrom(this.http.post('/api/settings/restart', {}));
    this.noticeSeverity.set('info');
    this.notice.set('Restart scheduled.');
  }
}
