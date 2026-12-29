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
import {
  VsButtonComponent,
  VsMessageComponent,
  VsPasswordComponent,
  VsProgressComponent,
  VsTagComponent,
  VsToggleComponent,
  VsTooltipDirective,
} from '../../shared/ui';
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

type SettingsTabId = 'connections' | 'locations' | 'storage' | 'preferences' | 'mqtt' | 'security';

@Component({
  selector: 'vs-settings',
  imports: [
    FormsModule,
    VsButtonComponent,
    VsMessageComponent,
    VsPasswordComponent,
    VsProgressComponent,
    VsTagComponent,
    VsToggleComponent,
    VsTooltipDirective,
    SettingsAlertsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-5xl mx-auto flex flex-col gap-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 class="text-xl font-semibold">Settings</h1>
          <p class="text-xs text-[var(--vs-muted)]">Connections, locations, storage retention, MQTT, and security</p>
        </div>
        <vs-button
          label="Save Changes"
          icon="save"
          [loading]="saving()"
          tooltip="Persist updated settings to /config/config.json"
          (clicked)="save()"
        />
      </div>

      @if (notice()) {
        <vs-message [severity]="noticeSeverity()">{{ notice() }}</vs-message>
      }

      <div class="flex flex-wrap gap-1 border-b border-[var(--vs-border)] pb-1">
        @for (t of tabs; track t.id) {
          <button
            type="button"
            (click)="selectTab(t.id)"
            [vsTooltip]="t.tip"
            class="px-3 py-1.5 text-xs font-medium rounded-t-lg border-b-2 cursor-pointer"
            [class]="activeTab() === t.id ? 'border-[var(--vs-accent)] text-[var(--vs-fg)] bg-[var(--vs-surface)]' : 'border-transparent text-[var(--vs-muted)] hover:text-[var(--vs-fg)]'"
          >
            {{ t.label }}
          </button>
        }
      </div>

      @if (activeTab() === 'connections') {
        <div class="grid md:grid-cols-2 gap-4">
          <div class="vs-card p-4 flex flex-col gap-3">
            <h2 class="text-sm font-semibold">Primary Connection</h2>
            <div class="flex gap-2">
              <input type="text" [(ngModel)]="form['ADDRESS']" placeholder="192.168.1.254" class="vs-input flex-1" />
              <vs-button label="Test" severity="secondary" size="sm" tooltip="Test HTTP reachability to primary address" (clicked)="probe(form['ADDRESS'])" />
            </div>
            <select [(ngModel)]="form['PRIMARY_SCOPE']" (ngModelChange)="loadScopePreview()" class="vs-select w-full" aria-label="Primary scope">
              @for (o of scopeOptions; track o.value) {
                <option [value]="o.value">{{ o.label }}</option>
              }
            </select>
            <label class="flex items-center gap-2 text-sm">
              <vs-toggle [(checked)]="form['PRIMARY_GPS_TRIAGE']" ariaLabel="Primary GPS triage" />
              <span>GPS Triage (geofence skip &amp; braking priority)</span>
            </label>
            @if (scopePreview(); as sp) {
              <span class="text-xs text-[var(--vs-muted)]">
                Would download {{ sp.would_download }}, hold {{ sp.would_hold }}, strand {{ sp.would_strand }}.
              </span>
            }
          </div>

          <div class="vs-card p-4 flex flex-col gap-3">
            <h2 class="text-sm font-semibold">Alternative / Fallback</h2>
            <div class="flex gap-2">
              <input type="text" [(ngModel)]="form['ADDRESS_FALLBACK']" placeholder="optional backup IP/host" class="vs-input flex-1" />
              <vs-button label="Test" severity="secondary" size="sm" tooltip="Test HTTP reachability to fallback address" (clicked)="probe(form['ADDRESS_FALLBACK'])" />
            </div>
            <select [(ngModel)]="form['ALTERNATIVE_SCOPE']" (ngModelChange)="loadScopePreview()" class="vs-select w-full" aria-label="Alternative scope">
              @for (o of scopeOptions; track o.value) {
                <option [value]="o.value">{{ o.label }}</option>
              }
            </select>
            <label class="flex items-center gap-2 text-sm">
              <vs-toggle [(checked)]="form['ALTERNATIVE_GPS_TRIAGE']" ariaLabel="Alternative GPS triage" />
              <span>GPS Triage on alternative link</span>
            </label>
            @if (probeStatus()) {
              <span class="text-xs text-[var(--vs-muted)]">{{ probeStatus() }}</span>
            }
          </div>
        </div>
      } @else if (activeTab() === 'locations') {
        <div class="flex flex-col gap-3">
          <div #locMap class="vs-gesture-surface h-56 w-full rounded-lg border border-[var(--vs-border)] overflow-hidden"></div>
          <div class="flex flex-col gap-2">
            @for (loc of locations(); track $index) {
              <div class="vs-surface-alt rounded-lg p-3 grid sm:grid-cols-6 gap-2 items-center text-xs">
                <input type="text" [(ngModel)]="loc.name" placeholder="Name" class="vs-input sm:col-span-1" />
                <input type="number" [(ngModel)]="loc.lat" min="-90" max="90" step="0.0001" class="vs-input" vsTooltip="Latitude" />
                <input type="number" [(ngModel)]="loc.lon" min="-180" max="180" step="0.0001" class="vs-input" vsTooltip="Longitude" />
                <input type="number" [(ngModel)]="loc.radius_m" min="5" max="500" class="vs-input" vsTooltip="Radius in meters" />
                <label class="flex items-center gap-2">
                  <vs-toggle [(checked)]="loc.exclude_recordings" ariaLabel="Exclude recordings" tooltip="Auto-skip downloading clips recorded inside this zone" />
                  <span>Exclude</span>
                </label>
                <div class="flex items-center justify-end gap-1.5">
                  <button type="button" class="cursor-pointer border-0 bg-transparent p-0" (click)="setHome($index)">
                    <vs-tag [severity]="loc.is_home ? 'success' : 'secondary'" [value]="loc.is_home ? 'Home' : 'Place'" tooltip="Click to mark as Home (never sent to geocoder)" />
                  </button>
                  <vs-button icon="trash" severity="danger" size="xs" [text]="true" tooltip="Remove location" ariaLabel="Remove location" (clicked)="removeLocation($index)" />
                </div>
              </div>
            }
          </div>
          <vs-button label="Add Location" icon="plus" size="sm" severity="secondary" tooltip="Add a named geofence or Home location" (clicked)="addLocation()" />
        </div>
      } @else if (activeTab() === 'storage') {
        <div class="vs-card p-4 flex flex-col gap-4">
          @if (storage(); as st) {
            <div class="flex items-center justify-between text-sm">
              <span>Mode: <strong class="capitalize">{{ st.mode }}</strong></span>
              <span>{{ formatBytes(st.used_bytes) }} / {{ formatBytes(st.total_bytes) }} ({{ st.used_pct ?? 0 }}%)</span>
            </div>
            <vs-progress [value]="st.used_pct ?? 0" />
          }
          <div class="grid sm:grid-cols-3 gap-3 text-xs">
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Max Days (0 = off)</span>
              <input type="number" [(ngModel)]="form['RETENTION_MAX_DAYS']" min="0" max="3650" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Disk Limit % (0 = off)</span>
              <input type="number" [(ngModel)]="form['RETENTION_DISK_PCT']" min="0" max="99" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Quota GiB (0 = FS)</span>
              <input type="number" [(ngModel)]="form['RECORDINGS_QUOTA_GB']" min="0" class="vs-input" />
            </label>
          </div>
          <label class="flex items-center gap-2 text-sm">
            <vs-toggle [(checked)]="form['RETENTION_PROTECT_RO']" ariaLabel="Protect RO clips" />
            <span>Protect locked (RO) recordings from retention eviction</span>
          </label>
        </div>
      } @else if (activeTab() === 'preferences') {
        <div class="vs-card p-4 grid sm:grid-cols-2 gap-4 text-xs">
          <label class="flex flex-col gap-1">
            <span class="text-[var(--vs-muted)]">Instance Name</span>
            <input type="text" [(ngModel)]="form['INSTANCE_NAME']" class="vs-input" />
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[var(--vs-muted)]">Theme</span>
            <select [(ngModel)]="form['THEME']" (ngModelChange)="theme.setMode($event)" class="vs-select">
              @for (o of themeOptions; track o.value) {
                <option [value]="o.value">{{ o.label }}</option>
              }
            </select>
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[var(--vs-muted)]">Archive Grouping</span>
            <select [(ngModel)]="form['GROUPING']" class="vs-select">
              @for (o of groupingOptions; track o.value) {
                <option [value]="o.value">{{ o.label }}</option>
              }
            </select>
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[var(--vs-muted)]">Export Encoder</span>
            <select [(ngModel)]="form['EXPORT_ENCODER']" class="vs-select">
              @for (o of encoderOptions; track o.value) {
                <option [value]="o.value">{{ o.label }}</option>
              }
            </select>
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[var(--vs-muted)]">Distance Units</span>
            <select [(ngModel)]="form['DISTANCE_UNITS']" class="vs-select">
              @for (o of unitOptions; track o.value) {
                <option [value]="o.value">{{ o.label }}</option>
              }
            </select>
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[var(--vs-muted)]">Nominatim Email</span>
            <input type="email" [(ngModel)]="form['NOMINATIM_EMAIL']" placeholder="optional" class="vs-input" />
          </label>
        </div>
      } @else if (activeTab() === 'mqtt') {
        <div class="vs-card p-4 flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <label class="flex items-center gap-2 text-sm">
              <vs-toggle [(checked)]="form['MQTT_ENABLED']" ariaLabel="Enable MQTT" />
              <span>Enable Home Assistant MQTT</span>
            </label>
            <vs-tag severity="secondary" [value]="mqttStatus()?.state ?? 'idle'" tooltip="Current MQTT broker connection state" />
          </div>
          <div class="grid sm:grid-cols-3 gap-3">
            <input type="text" [(ngModel)]="form['MQTT_HOST']" placeholder="broker.local" class="vs-input sm:col-span-2" />
            <input type="number" [(ngModel)]="form['MQTT_PORT']" min="1" max="65535" class="vs-input" vsTooltip="MQTT broker TCP port (default 1883)" />
          </div>
          <div class="grid sm:grid-cols-2 gap-3">
            <input type="text" [(ngModel)]="form['MQTT_USERNAME']" placeholder="Username" class="vs-input" />
            <vs-password [(value)]="form['MQTT_PASSWORD']" placeholder="Password" />
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <vs-button label="Test Connection" icon="bolt" size="sm" severity="secondary" tooltip="Verify MQTT broker credentials and connectivity" (clicked)="testMqtt()" />
            @if (mqttTestMsg()) {
              <span class="text-xs text-[var(--vs-muted)]">{{ mqttTestMsg() }}</span>
            }
          </div>
          <vs-settings-alerts [(webhookUrl)]="form['WEBHOOK_URL']" />
        </div>
      } @else {
        <div class="flex flex-col gap-4">
          <div class="vs-card p-4 flex flex-col gap-3">
            <h2 class="text-sm font-semibold">Change Password</h2>
            <div class="grid sm:grid-cols-2 gap-3">
              <vs-password [(value)]="curPassword" placeholder="Current password" autocomplete="current-password" />
              <vs-password [(value)]="newPassword" placeholder="New password (min 8 chars)" autocomplete="new-password" />
            </div>
            <div>
              <vs-button label="Update Password" icon="key" size="sm" tooltip="Update your admin login password" (clicked)="changePassword()" />
            </div>
          </div>

          <div class="vs-card p-4 flex flex-wrap items-center gap-3">
            <vs-button label="Rotate Session Secret" icon="shield" severity="danger" size="sm" tooltip="Invalidate all active sessions across every browser immediately" (clicked)="rotateSecret()" />
            <vs-button label="Download Debug Bundle" icon="file-export" severity="secondary" size="sm" tooltip="Export redacted logs and config diagnostics" (clicked)="downloadDebug()" />
            <vs-button label="Restart Container" icon="power" severity="warn" size="sm" tooltip="Restart the ViofoSync service process" (clicked)="restart()" />
          </div>
        </div>
      }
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

  readonly activeTab = signal<SettingsTabId>('connections');
  readonly tabs: ReadonlyArray<{ id: SettingsTabId; label: string; tip: string }> = [
    { id: 'connections', label: 'Connections', tip: 'Primary and fallback dashcam network links' },
    { id: 'locations', label: 'Locations', tip: 'Home and geofence exclusion zones' },
    { id: 'storage', label: 'Storage', tip: 'Retention limits, disk quota, and RO protection' },
    { id: 'preferences', label: 'Preferences', tip: 'Theme, grouping, encoder, and units' },
    { id: 'mqtt', label: 'MQTT & Alerts', tip: 'Home Assistant MQTT, webhooks, and Web Push' },
    { id: 'security', label: 'Security', tip: 'Password, session secret rotation, and diagnostics' },
  ];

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
    this.tryInitMap();
  }

  selectTab(id: SettingsTabId): void {
    if (this.activeTab() === id) return;
    if (this.activeTab() === 'locations') {
      this.map?.remove();
      this.map = null;
    }
    this.activeTab.set(id);
    if (id === 'locations') {
      setTimeout(() => this.tryInitMap(), 0);
    }
  }

  private tryInitMap(): void {
    if (this.map || !this.locMapRef?.nativeElement) return;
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
