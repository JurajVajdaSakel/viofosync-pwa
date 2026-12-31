import { HttpClient } from '@angular/common/http';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  ViewChild,
  effect,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Map as MapLibreMap, type GeoJSONSource } from 'maplibre-gl';
import {
  SettingsSchema,
  type LocationPlace,
  type MqttStatusDto,
  type ProbeResultDto,
  type ScopePreviewDto,
  type SettingsConfig,
  type SettingsResponseDto,
  type StorageUsageDto,
} from '@viofosync/shared';
import { AuthStore } from '../../core/auth.store';
import { apiErrorMsg, formatBytes } from '../../core/format';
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

function cloneLocations(raw: unknown): LocationPlace[] {
  return ((raw as LocationPlace[] | undefined) ?? []).map((l) => ({ ...l }));
}

function defaultSettingsForm(): SettingsConfig {
  return SettingsSchema.parse({});
}

function formatProbeStatus(res: ProbeResultDto): string {
  if (!res.ok) return res.error ?? 'Unreachable';
  const note =
    res.novatek_ok === true
      ? ' · Novatek heartbeat OK'
      : res.novatek_ok === false
        ? ' · TCP open, heartbeat did not answer'
        : '';
  return `Reachable in ${res.latency_ms} ms${note}`;
}

function syncLocationMapLayer(map: MapLibreMap, locs: LocationPlace[], flyToFirst: boolean): void {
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
  if (flyToFirst && locs.length > 0) map.flyTo({ center: [locs[0].lon, locs[0].lat], zoom: 13 });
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
        <div class="flex flex-col gap-4">
          <div class="grid md:grid-cols-2 gap-4">
            <div class="vs-card p-4 flex flex-col gap-3">
              <h2 class="text-sm font-semibold">Primary Connection</h2>
              <div class="flex gap-2">
                <input type="text" [(ngModel)]="form.ADDRESS" placeholder="192.168.1.254" class="vs-input flex-1" />
                <vs-button label="Test" severity="secondary" size="sm" tooltip="Test HTTP reachability to primary address" (clicked)="probe(form.ADDRESS)" />
              </div>
              <select [(ngModel)]="form.PRIMARY_SCOPE" (ngModelChange)="loadScopePreview()" class="vs-select w-full" aria-label="Primary scope">
                @for (o of scopeOptions; track o.value) {
                  <option [value]="o.value">{{ o.label }}</option>
                }
              </select>
              <label class="flex items-center gap-2 text-sm">
                <vs-toggle [(checked)]="form.PRIMARY_GPS_TRIAGE" ariaLabel="Primary GPS triage" />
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
                <input type="text" [(ngModel)]="form.ADDRESS_FALLBACK" placeholder="optional backup IP/host" class="vs-input flex-1" />
                <vs-button label="Test" severity="secondary" size="sm" tooltip="Test HTTP reachability to fallback address" (clicked)="probe(form.ADDRESS_FALLBACK)" />
              </div>
              <select [(ngModel)]="form.ALTERNATIVE_SCOPE" (ngModelChange)="loadScopePreview()" class="vs-select w-full" aria-label="Alternative scope">
                @for (o of scopeOptions; track o.value) {
                  <option [value]="o.value">{{ o.label }}</option>
                }
              </select>
              <label class="flex items-center gap-2 text-sm">
                <vs-toggle [(checked)]="form.ALTERNATIVE_GPS_TRIAGE" ariaLabel="Alternative GPS triage" />
                <span>GPS Triage on alternative link</span>
              </label>
              @if (probeStatus()) {
                <span class="text-xs text-[var(--vs-muted)]">{{ probeStatus() }}</span>
              }
            </div>
          </div>

          <div class="vs-card p-4 flex flex-col gap-3 text-xs">
            <h2 class="text-sm font-semibold">Sync Schedule &amp; Safety</h2>
            <div class="grid sm:grid-cols-4 gap-3">
              <label class="flex items-center gap-2 sm:col-span-1">
                <vs-toggle [(checked)]="form.ENABLE_SCHEDULED_SYNC" ariaLabel="Enable scheduled sync" />
                <span>Scheduled Sync</span>
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-[var(--vs-muted)]">Interval (60–86400s)</span>
                <input type="number" [(ngModel)]="form.SYNC_INTERVAL" min="60" max="86400" class="vs-input" />
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-[var(--vs-muted)]">HTTP Timeout (1–60s)</span>
                <input type="number" [(ngModel)]="form.TIMEOUT" min="1" max="60" class="vs-input" />
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-[var(--vs-muted)]">Max Retries (1–20)</span>
                <input type="number" [(ngModel)]="form.MAX_DOWNLOAD_ATTEMPTS" min="1" max="20" class="vs-input" />
              </label>
            </div>
            <div class="flex flex-wrap items-center gap-5 pt-1">
              <label class="flex items-center gap-2">
                <span class="text-[var(--vs-muted)]">Listing Mode</span>
                <select [(ngModel)]="form.LISTING_MODE" class="vs-select" aria-label="Listing mode" vsTooltip="Auto uses paged cmd=9328 when HTML is off on supported models">
                  @for (o of listingModeOptions; track o.value) {
                    <option [value]="o.value">{{ o.label }}</option>
                  }
                </select>
              </label>
              <label class="flex items-center gap-2">
                <vs-toggle [(checked)]="form.HTML" ariaLabel="Use HTML directory listing" />
                <span>Use HTML directory listing</span>
              </label>
              <label class="flex items-center gap-2" vsTooltip="Opt-in: switches camera to Playback mode (briefly pauses active recording) to sync external SSD footage via cmd=9327">
                <vs-toggle [(checked)]="form.SYNC_SSD_ENABLED" ariaLabel="Sync external SSD" />
                <span>Sync external SSD (pauses rec briefly)</span>
              </label>
              <label class="flex items-center gap-2" vsTooltip="Sync camera date/time from server clock once every 12h when camera has no GPS fix">
                <vs-toggle [(checked)]="form.AUTO_SYNC_CAMERA_CLOCK" ariaLabel="Auto-sync camera clock" />
                <span>Auto-sync camera clock (no GPS fix)</span>
              </label>
              <label class="flex items-center gap-2" vsTooltip="Opt-in (Primary link only): after all eligible clips finish downloading, arms auto power-off (cmd=3007=1), stops recording (cmd=2001=0), and turns off Wi-Fi (cmd=8201=0) so the camera shuts down after ~10 min. Automatically disarms cmd=3007=0 on future syncs.">
                <vs-toggle [(checked)]="form.AUTO_POWER_OFF_AFTER_SYNC" ariaLabel="Power off camera after sync finishes" />
                <span>Power off camera after sync finishes</span>
              </label>
              <label class="flex items-center gap-2" vsTooltip="Caution: permanently deletes verified clips from the camera SD card after download">
                <vs-toggle [(checked)]="form.DELETE_AFTER_DOWNLOAD" ariaLabel="Delete after download" />
                <span>Delete from camera after download</span>
              </label>
              <label class="flex items-center gap-2" vsTooltip="Caution: allows deleting locked RO event clips from the camera after download">
                <vs-toggle [(checked)]="form.DELETE_RO_AFTER_DOWNLOAD" ariaLabel="Delete RO after download" />
                <span>Delete RO clips after download</span>
              </label>
            </div>
          </div>
        </div>
      } @else if (activeTab() === 'locations') {
        <div class="flex flex-col gap-3">
          <div #locMap class="vs-gesture-surface h-60 w-full rounded-lg border border-[var(--vs-border)] overflow-hidden"></div>
          <p class="text-[11px] text-[var(--vs-muted)]">
            Click a row to select it, then click the map to reposition — or click the map with nothing selected to add a pin.
          </p>
          <div class="flex flex-col gap-2">
            @for (loc of locations(); track $index) {
              <div
                class="vs-surface-alt rounded-lg p-3 grid sm:grid-cols-6 gap-2 items-center text-xs border cursor-pointer"
                [class]="selectedLocationIdx() === $index ? 'border-[var(--vs-accent)]' : 'border-transparent'"
                (click)="selectedLocationIdx.set($index)"
              >
                <input type="text" [(ngModel)]="loc.name" placeholder="Name" class="vs-input sm:col-span-1" (click)="$event.stopPropagation()" />
                <input type="number" [(ngModel)]="loc.lat" (ngModelChange)="renderLocations(false)" min="-90" max="90" step="0.0001" class="vs-input" vsTooltip="Latitude" (click)="$event.stopPropagation()" />
                <input type="number" [(ngModel)]="loc.lon" (ngModelChange)="renderLocations(false)" min="-180" max="180" step="0.0001" class="vs-input" vsTooltip="Longitude" (click)="$event.stopPropagation()" />
                <input type="number" [(ngModel)]="loc.radius_m" (ngModelChange)="renderLocations(false)" min="5" max="500" class="vs-input" vsTooltip="Radius in meters" (click)="$event.stopPropagation()" />
                <label class="flex items-center gap-2" (click)="$event.stopPropagation()">
                  <vs-toggle [(checked)]="loc.exclude_recordings" ariaLabel="Exclude recordings" tooltip="Auto-skip downloading clips recorded inside this zone" />
                  <span>Exclude</span>
                </label>
                <div class="flex items-center justify-end gap-1.5" (click)="$event.stopPropagation()">
                  <button type="button" class="cursor-pointer border-0 bg-transparent p-0" (click)="setHome($index)">
                    <vs-tag [severity]="loc.is_home ? 'success' : 'secondary'" [value]="loc.is_home ? 'Home' : 'Place'" tooltip="Click to mark as Home (never sent to geocoder)" />
                  </button>
                  <vs-button icon="trash" severity="danger" size="xs" [text]="true" tooltip="Remove location" ariaLabel="Remove location" (clicked)="removeLocation($index)" />
                </div>
              </div>
            }
          </div>
          <div class="flex items-center gap-2">
            <vs-button label="Add Location" icon="plus" size="sm" severity="secondary" tooltip="Add a named geofence or Home location" (clicked)="addLocation()" />
            @if (selectedLocationIdx() !== null) {
              <vs-button label="Clear Pin Selection" size="sm" severity="secondary" [text]="true" (clicked)="selectedLocationIdx.set(null)" />
            }
          </div>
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
          <div class="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Max Days (0 = off)</span>
              <input type="number" [(ngModel)]="form.RETENTION_MAX_DAYS" min="0" max="3650" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Disk Limit % (0 = off)</span>
              <input type="number" [(ngModel)]="form.RETENTION_DISK_PCT" min="0" max="99" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Disk Critical % (0 = off)</span>
              <input type="number" [(ngModel)]="form.DISK_CRITICAL_PCT" min="0" max="100" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Quota GiB (0 = FS)</span>
              <input type="number" [(ngModel)]="form.RECORDINGS_QUOTA_GB" min="0" class="vs-input" />
            </label>
          </div>
          <label class="flex flex-col gap-1 text-xs">
            <span class="text-[var(--vs-muted)]">Import Folder Path (optional override)</span>
            <input type="text" [(ngModel)]="form.IMPORT_PATH" placeholder="/recordings/import" class="vs-input max-w-md" />
          </label>
          <label class="flex items-center gap-2 text-sm">
            <vs-toggle [(checked)]="form.RETENTION_PROTECT_RO" ariaLabel="Protect RO clips" />
            <span>Protect locked (RO) recordings from retention eviction</span>
          </label>
        </div>
      } @else if (activeTab() === 'preferences') {
        <div class="vs-card p-4 flex flex-col gap-4 text-xs">
          <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Instance Name</span>
              <input type="text" [(ngModel)]="form.INSTANCE_NAME" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Theme</span>
              <select [(ngModel)]="form.THEME" (ngModelChange)="theme.setMode($event)" class="vs-select">
                @for (o of themeOptions; track o.value) {
                  <option [value]="o.value">{{ o.label }}</option>
                }
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Archive Grouping</span>
              <select [(ngModel)]="form.GROUPING" class="vs-select">
                @for (o of groupingOptions; track o.value) {
                  <option [value]="o.value">{{ o.label }}</option>
                }
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Export Encoder</span>
              <select [(ngModel)]="form.EXPORT_ENCODER" class="vs-select">
                @for (o of encoderOptions; track o.value) {
                  <option [value]="o.value">{{ o.label }}</option>
                }
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Default PiP Corner</span>
              <select [(ngModel)]="form.PIP_POSITION" class="vs-select">
                @for (o of pipOptions; track o.value) {
                  <option [value]="o.value">{{ o.label }}</option>
                }
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Distance Units</span>
              <select [(ngModel)]="form.DISTANCE_UNITS" class="vs-select">
                @for (o of unitOptions; track o.value) {
                  <option [value]="o.value">{{ o.label }}</option>
                }
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Brake Anomaly Threshold (g)</span>
              <input type="number" [(ngModel)]="form.ANOMALY_BRAKE_G" min="-2" max="-0.1" step="0.05" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Low Voltage Alert (V, 0=off)</span>
              <input type="number" [(ngModel)]="form.LOW_VOLTAGE_ALERT_V" min="0" max="30" step="0.1" class="vs-input" vsTooltip="Alert when camera reports vehicle voltage at or below this threshold (0 disables)" />
            </label>
            <label class="flex flex-col gap-1 sm:col-span-2">
              <span class="text-[var(--vs-muted)]">Nominatim Email</span>
              <input type="email" [(ngModel)]="form.NOMINATIM_EMAIL" placeholder="optional" class="vs-input" />
            </label>
          </div>
          <div class="flex flex-wrap gap-5 pt-2 border-t border-[var(--vs-border)]">
            <label class="flex items-center gap-2">
              <vs-toggle [(checked)]="form.GEOCODE_ENABLED" (checkedChange)="theme.onlineMapTiles.set($event)" ariaLabel="Enable online geocoding and map tiles" />
              <span>Online map tiles &amp; geocoding</span>
            </label>
            <label class="flex items-center gap-2">
              <vs-toggle [(checked)]="form.GPS_EXTRACT" ariaLabel="Extract GPS sidecars" />
              <span>Extract GPX sidecars</span>
            </label>
            <label class="flex items-center gap-2">
              <vs-toggle [(checked)]="form.DERIVE_THUMBS_EAGER" ariaLabel="Eagerly generate thumbnails" />
              <span>Eager thumbs</span>
            </label>
            <label class="flex items-center gap-2">
              <vs-toggle [(checked)]="form.DERIVE_FILMSTRIPS_EAGER" ariaLabel="Eagerly generate filmstrips" />
              <span>Eager filmstrips</span>
            </label>
            <label class="flex items-center gap-2">
              <vs-toggle [(checked)]="form.DERIVE_PROXIES_EAGER" ariaLabel="Eagerly generate 540p proxies" />
              <span>Eager 540p proxies</span>
            </label>
          </div>
        </div>
      } @else if (activeTab() === 'mqtt') {
        <div class="vs-card p-4 flex flex-col gap-3 text-xs">
          <div class="flex items-center justify-between">
            <label class="flex items-center gap-2 text-sm">
              <vs-toggle [(checked)]="form.MQTT_ENABLED" ariaLabel="Enable MQTT" />
              <span>Enable Home Assistant MQTT</span>
            </label>
            <vs-tag severity="secondary" [value]="mqttStatus()?.state ?? 'idle'" tooltip="Current MQTT broker connection state" />
          </div>
          <div class="grid sm:grid-cols-3 gap-3">
            <input type="text" [(ngModel)]="form.MQTT_HOST" placeholder="broker.local" class="vs-input sm:col-span-2" />
            <input type="number" [(ngModel)]="form.MQTT_PORT" min="1" max="65535" class="vs-input" vsTooltip="MQTT broker TCP port (default 1883)" />
          </div>
          <div class="grid sm:grid-cols-2 gap-3">
            <input type="text" [(ngModel)]="form.MQTT_USERNAME" placeholder="Username" class="vs-input" />
            <vs-password [(value)]="form.MQTT_PASSWORD" placeholder="Password" />
          </div>
          <div class="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Client ID</span>
              <input type="text" [(ngModel)]="form.MQTT_CLIENT_ID" placeholder="auto" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Discovery Prefix</span>
              <input type="text" [(ngModel)]="form.MQTT_DISCOVERY_PREFIX" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">Node ID</span>
              <input type="text" [(ngModel)]="form.MQTT_NODE_ID" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[var(--vs-muted)]">QoS</span>
              <select [(ngModel)]="form.MQTT_QOS" class="vs-select">
                <option [ngValue]="0">0 (At most once)</option>
                <option [ngValue]="1">1 (At least once)</option>
                <option [ngValue]="2">2 (Exactly once)</option>
              </select>
            </label>
          </div>
          <div class="flex flex-wrap items-center gap-5">
            <label class="flex items-center gap-2">
              <vs-toggle [(checked)]="form.MQTT_TLS" ariaLabel="Use TLS for MQTT" />
              <span>Use TLS (mqtts)</span>
            </label>
            <label class="flex items-center gap-2">
              <vs-toggle [(checked)]="form.MQTT_DISCOVERY_ENABLED" ariaLabel="Enable HA Discovery" />
              <span>Home Assistant Discovery</span>
            </label>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <vs-button label="Test Connection" icon="bolt" size="sm" severity="secondary" tooltip="Verify MQTT broker credentials and connectivity" (clicked)="testMqtt()" />
            @if (mqttTestMsg()) {
              <span class="text-xs text-[var(--vs-muted)]">{{ mqttTestMsg() }}</span>
            }
          </div>
          <vs-settings-alerts [(webhookUrl)]="form.WEBHOOK_URL" [(webhookEvents)]="webhookEvents" />
        </div>
      } @else {
        <div class="flex flex-col gap-4">
          <div class="vs-card p-4 flex flex-col gap-3">
            <h2 class="text-sm font-semibold">Change Password</h2>
            <div class="grid sm:grid-cols-2 gap-3">
              <vs-password [(value)]="curPassword" placeholder="Current password" autocomplete="current-password" />
              <vs-password [(value)]="newPassword" placeholder="New password (min 8 chars)" autocomplete="new-password" />
            </div>
            <label class="flex items-center gap-2 text-xs">
              <vs-toggle [(checked)]="logoutOthers" ariaLabel="Sign out other sessions" />
              <span>Sign out all other active browser sessions</span>
            </label>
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
  private lastStyleKey = '';

  readonly activeTab = signal<SettingsTabId>('connections');
  readonly tabs: ReadonlyArray<{ id: SettingsTabId; label: string; tip: string }> = [
    { id: 'connections', label: 'Connections', tip: 'Primary and fallback dashcam network links' },
    { id: 'locations', label: 'Locations', tip: 'Home and geofence exclusion zones' },
    { id: 'storage', label: 'Storage', tip: 'Retention limits, disk quota, and RO protection' },
    { id: 'preferences', label: 'Preferences', tip: 'Theme, grouping, encoder, and units' },
    { id: 'mqtt', label: 'MQTT & Alerts', tip: 'Home Assistant MQTT, webhooks, and Web Push' },
    { id: 'security', label: 'Security', tip: 'Password, session secret rotation, and diagnostics' },
  ];

  form: SettingsConfig = defaultSettingsForm();
  webhookEvents: string[] = [];
  readonly locations = signal<LocationPlace[]>([]);
  readonly selectedLocationIdx = signal<number | null>(null);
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
  logoutOthers = false;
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
  readonly pipOptions = [
    { label: 'Top right', value: 'top_right' },
    { label: 'Top left', value: 'top_left' },
    { label: 'Bottom right', value: 'bottom_right' },
    { label: 'Bottom left', value: 'bottom_left' },
  ];
  readonly unitOptions = [
    { label: 'Kilometres', value: 'km' },
    { label: 'Miles', value: 'miles' },
  ];
  readonly listingModeOptions = [
    { label: 'Auto', value: 'auto' },
    { label: 'HTML (fast)', value: 'html' },
    { label: 'Paged (cmd=9328)', value: 'paged' },
    { label: 'XML (cmd=3015)', value: 'xml' },
  ];

  constructor() {
    effect(() => {
      const dark = this.theme.isDarkActive();
      const online = this.theme.onlineMapTiles();
      const key = `${dark}:${online}`;
      if (!this.map || key === this.lastStyleKey) return;
      this.lastStyleKey = key;
      this.map.setStyle(buildMapStyle(dark, online));
      this.map.once('style.load', () => this.renderLocations(false));
    });
  }

  async ngOnInit(): Promise<void> {
    const [settings, storage, mqtt] = await Promise.all([
      firstValueFrom(this.http.get<SettingsResponseDto>('/api/settings')),
      firstValueFrom(this.http.get<StorageUsageDto>('/api/storage/usage')),
      firstValueFrom(this.http.get<MqttStatusDto>('/api/mqtt/status')),
    ]);
    this.applyEditable(settings.editable);
    this.storage.set(storage);
    this.mqttStatus.set(mqtt);
    await this.loadScopePreview();
    this.renderLocations(true);
  }

  private applyEditable(editable: Record<string, unknown>): void {
    this.form = { ...defaultSettingsForm(), ...(editable as Partial<SettingsConfig>) };
    this.webhookEvents = [...(this.form.WEBHOOK_EVENTS ?? [])];
    this.locations.set(cloneLocations(editable['LOCATIONS']));
    this.theme.onlineMapTiles.set(Boolean(this.form.GEOCODE_ENABLED));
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
      const dark = this.theme.isDarkActive();
      const online = this.theme.onlineMapTiles();
      this.lastStyleKey = `${dark}:${online}`;
      this.map = new MapLibreMap({
        container: this.locMapRef.nativeElement,
        style: buildMapStyle(dark, online),
        center: [-79.38, 43.65],
        zoom: 11,
      });
      this.map.on('load', () => this.renderLocations(true));
      this.map.on('click', (ev) => this.onMapClick(ev.lngLat.lat, ev.lngLat.lng));
    } catch {
      // Headless / no WebGL
    }
  }

  private onMapClick(latRaw: number, lonRaw: number): void {
    const lat = Number(latRaw.toFixed(5));
    const lon = Number(lonRaw.toFixed(5));
    const sel = this.selectedLocationIdx();
    if (sel !== null && sel < this.locations().length) {
      this.locations.update((prev) => prev.map((l, i) => (i === sel ? { ...l, lat, lon } : l)));
    } else {
      this.locations.update((prev) => [
        ...prev,
        { name: `Pin ${prev.length + 1}`, lat, lon, radius_m: 30, exclude_recordings: false, is_home: prev.length === 0 },
      ]);
      this.selectedLocationIdx.set(this.locations().length - 1);
    }
    this.renderLocations(false);
  }

  ngOnDestroy(): void {
    this.map?.remove();
    this.map = null;
  }

  renderLocations(flyToFirst = true): void {
    if (!this.map?.isStyleLoaded()) return;
    syncLocationMapLayer(this.map, this.locations(), flyToFirst);
  }

  async loadScopePreview(): Promise<void> {
    if (!this.form.PRIMARY_SCOPE) return;
    try {
      this.scopePreview.set(
        await firstValueFrom(
          this.http.get<ScopePreviewDto>('/api/queue/scope-preview', {
            params: {
              scope: this.form.PRIMARY_SCOPE,
              ...(this.form.ADDRESS_FALLBACK ? { other_scope: this.form.ALTERNATIVE_SCOPE } : {}),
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
      const { WEB_PASSWORD_HASH: _h, WEB_PASSWORD_DISABLED: _d, SESSION_SECRET: _s, ...editable } = this.form;
      const payload = { ...editable, WEBHOOK_EVENTS: this.webhookEvents, LOCATIONS: this.locations() };
      const res = await firstValueFrom(this.http.put<SettingsResponseDto>('/api/settings', payload));
      this.applyEditable(res.editable);
      this.noticeSeverity.set('success');
      this.notice.set(
        res.restart_required_keys.length > 0
          ? `Saved. Restart required for: ${res.restart_required_keys.join(', ')}`
          : 'Settings saved.',
      );
      this.renderLocations(false);
    } catch (err: unknown) {
      this.noticeSeverity.set('error');
      this.notice.set(apiErrorMsg(err, 'Save failed'));
    } finally {
      this.saving.set(false);
    }
  }

  async probe(address: string | null): Promise<void> {
    if (!address) return;
    const res = await firstValueFrom(
      this.http.post<ProbeResultDto>('/api/settings/test-dashcam', { address }),
    );
    this.probeStatus.set(formatProbeStatus(res));
  }

  addLocation(): void {
    this.locations.update((prev) => [
      ...prev,
      { name: 'Place', lat: 43.65, lon: -79.38, radius_m: 30, exclude_recordings: false, is_home: prev.length === 0 },
    ]);
    this.selectedLocationIdx.set(this.locations().length - 1);
    this.renderLocations(true);
  }

  removeLocation(idx: number): void {
    this.locations.update((prev) => prev.filter((_, i) => i !== idx));
    if (this.selectedLocationIdx() === idx) this.selectedLocationIdx.set(null);
    this.renderLocations(false);
  }

  setHome(idx: number): void {
    this.locations.update((prev) => prev.map((l, i) => ({ ...l, is_home: i === idx })));
  }

  async testMqtt(): Promise<void> {
    try {
      const res = await firstValueFrom(
        this.http.post<{ ok: boolean; detail: string }>('/api/mqtt/test', {
          host: this.form.MQTT_HOST,
          port: this.form.MQTT_PORT,
          username: this.form.MQTT_USERNAME,
          password: this.form.MQTT_PASSWORD,
          tls: this.form.MQTT_TLS,
          client_id: this.form.MQTT_CLIENT_ID,
        }),
      );
      this.mqttTestMsg.set(res.detail);
    } catch (err: unknown) {
      this.mqttTestMsg.set(apiErrorMsg(err, 'Test failed'));
    }
  }

  async changePassword(): Promise<void> {
    try {
      const res = await firstValueFrom(
        this.http.post<{ ok: boolean; csrf?: string }>('/api/settings/password', {
          current: this.curPassword,
          new_password: this.newPassword,
          logout_others: this.logoutOthers,
        }),
      );
      if (res.csrf) this.auth.csrfToken.set(res.csrf);
      this.curPassword = '';
      this.newPassword = '';
      this.logoutOthers = false;
      this.noticeSeverity.set('success');
      this.notice.set('Password updated.');
    } catch (err: unknown) {
      this.noticeSeverity.set('error');
      this.notice.set(apiErrorMsg(err, 'Password change failed'));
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
