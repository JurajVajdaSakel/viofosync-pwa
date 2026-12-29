import { HttpClient } from '@angular/common/http';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { Map as MapLibreMap, type GeoJSONSource } from 'maplibre-gl';
import { ButtonModule } from 'primeng/button';
import { InputNumberModule } from 'primeng/inputnumber';
import { MessageModule } from 'primeng/message';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import type {
  CameraCatalogDto,
  CameraGeofenceDto,
  CameraGpsDto,
  CameraInfoDto,
} from '@viofosync/shared';
import { formatBytes } from '../../core/format';
import { buildMapStyle, circlePolygonGeoJson, type GeoJsonFeatureCollection } from '../../core/map-style';
import { ThemeService } from '../../core/theme.service';

@Component({
  selector: 'vs-camera',
  imports: [FormsModule, ButtonModule, InputNumberModule, MessageModule, SelectModule, TagModule, ToggleSwitchModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-6xl mx-auto flex flex-col gap-4">
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-xl font-semibold">Camera Control</h1>
          <p class="text-xs text-[var(--vs-muted)]">Live device status, safe settings catalog, GPS SNR, and geofence zones</p>
        </div>
        <p-button label="Refresh" icon="pi pi-refresh" size="small" [loading]="loading()" (onClick)="loadAll()" />
      </div>

      @if (error()) {
        <p-message severity="warn">{{ error() }}</p-message>
      }

      @if (info(); as ci) {
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div class="vs-card p-3">
            <div class="text-xs text-[var(--vs-muted)]">Model</div>
            <div class="text-lg font-semibold mt-0.5">{{ ci.model }}</div>
            <div class="text-xs text-[var(--vs-muted)]">{{ firmwareLabel() }}</div>
          </div>
          <div class="vs-card p-3">
            <div class="text-xs text-[var(--vs-muted)]">Detected Lenses</div>
            <div class="text-lg font-semibold mt-0.5">{{ ci.camera_tag ?? '—' }}</div>
          </div>
          <div class="vs-card p-3">
            <div class="text-xs text-[var(--vs-muted)]">SD Free Space</div>
            <div class="text-lg font-semibold mt-0.5">{{ formatBytes(ci.free_space_bytes) }}</div>
          </div>
          <div class="vs-card p-3">
            <div class="text-xs text-[var(--vs-muted)]">SD Card Status</div>
            <p-tag
              class="mt-1"
              [severity]="cardTagSeverity()"
              [value]="ci.card_status_label ?? 'unknown'"
            />
          </div>
        </div>
      }

      <div class="grid lg:grid-cols-12 gap-4">
        <!-- Live GPS & Satellites -->
        <div class="lg:col-span-5 vs-card p-4 flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <h2 class="text-sm font-semibold">Live GPS Fix &amp; Satellites</h2>
            @if (gps()?.supported) {
              <p-tag [severity]="gpsTagSeverity()" [value]="gpsTagLabel()" />
            }
          </div>
          @if (gps()?.supported) {
            @if (gps()?.fix) {
              <div class="text-xs text-[var(--vs-muted)] font-mono">
                {{ gps()?.lat?.toFixed(5) }}, {{ gps()?.lon?.toFixed(5) }}
              </div>
            }
            <div class="flex items-end gap-1.5 h-24 pt-2 border-t border-[var(--vs-border)]">
              @for (sat of gps()?.satellites ?? []; track sat.num) {
                <div class="flex-1 flex flex-col items-center gap-1 min-w-[14px]">
                  <div class="w-full bg-[var(--vs-surface-alt)] rounded-t h-16 flex items-end overflow-hidden">
                    <div
                      class="w-full transition-all"
                      [class]="sat.snr > 0 ? 'bg-[var(--vs-ok)]' : 'bg-[var(--vs-border)]'"
                      [style.height.%]="Math.min(100, Math.max(4, sat.snr * 2))"
                    ></div>
                  </div>
                  <span class="text-[10px] text-[var(--vs-muted)]">{{ sat.num }}</span>
                </div>
              }
            </div>
          } @else {
            <p class="text-xs text-[var(--vs-muted)]">Connect a compatible camera to inspect live satellite telemetry.</p>
          }
        </div>

        <!-- Geofence map + controls -->
        <div class="lg:col-span-7 vs-card p-4 flex flex-col gap-3">
          <h2 class="text-sm font-semibold">Camera Geofence Zones</h2>
          <div #geoMap class="vs-gesture-surface h-48 w-full rounded-lg overflow-hidden border border-[var(--vs-border)]"></div>
          @if (geofence()?.supported) {
            <div class="grid sm:grid-cols-3 gap-2">
              @for (z of geofence()!.zones; track z.zone) {
                <div class="vs-surface-alt rounded-lg p-2.5 flex flex-col gap-2 text-xs">
                  <div class="flex items-center justify-between">
                    <span class="font-medium">Zone {{ z.zone }}</span>
                    <p-toggleswitch [ngModel]="z.enabled" (ngModelChange)="toggleZone(z.zone, $event)" />
                  </div>
                  <div class="text-[var(--vs-muted)]">
                    {{ z.configured ? z.radius_m + ' m radius' : 'Not captured' }}
                  </div>
                  <div class="flex items-center gap-1">
                    <p-inputnumber [(ngModel)]="captureRadius" [min]="20" [max]="500" suffix=" m" size="small" fluid />
                    <p-button label="Set" size="small" (onClick)="captureZone(z.zone)" />
                  </div>
                </div>
              }
            </div>
          } @else {
            <p class="text-xs text-[var(--vs-muted)]">Geofence zones unavailable until camera responds.</p>
          }
        </div>
      </div>

      <!-- Writable settings catalog -->
      @if (catalog(); as cat) {
        <div class="vs-card p-4 flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <h2 class="text-sm font-semibold">Writable Settings Catalog ({{ cat.model }})</h2>
            @if (cat.recording === 1) {
              <p-tag severity="danger" value="Recording Active" />
            }
          </div>
          <div class="grid md:grid-cols-2 lg:grid-cols-3 gap-3">
            @for (s of cat.settings; track s.cmd) {
              <div class="vs-surface-alt rounded-lg p-3 flex flex-col gap-1.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-medium truncate" [title]="s.key">{{ s.key }}</span>
                  <span class="text-[10px] font-mono text-[var(--vs-muted)]">#{{ s.cmd }}</span>
                </div>
                <p-select
                  [options]="s.options"
                  optionLabel="value"
                  optionValue="index"
                  [ngModel]="s.current"
                  (ngModelChange)="updateSetting(s.key, $event)"
                  [disabled]="!s.supported"
                  fluid
                />
                @if (!s.supported && s.unsupported_reason) {
                  <span class="text-[11px] text-[var(--vs-warn)]">{{ s.unsupported_reason }}</span>
                }
              </div>
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class CameraComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly theme = inject(ThemeService);

  @ViewChild('geoMap') mapRef?: ElementRef<HTMLDivElement>;
  private map: MapLibreMap | null = null;

  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly info = signal<CameraInfoDto | null>(null);
  readonly catalog = signal<CameraCatalogDto | null>(null);
  readonly gps = signal<CameraGpsDto | null>(null);
  readonly geofence = signal<CameraGeofenceDto | null>(null);

  readonly firmwareLabel = computed(() => {
    const ci = this.info();
    return ci?.firmware_parts?.version ?? ci?.firmware ?? '—';
  });
  readonly cardTagSeverity = computed<'success' | 'danger'>(() =>
    this.info()?.card_status === 1 ? 'success' : 'danger',
  );
  readonly gpsTagSeverity = computed<'success' | 'warn'>(() => (this.gps()?.fix ? 'success' : 'warn'));
  readonly gpsTagLabel = computed(() => {
    const g = this.gps();
    return g?.fix ? `${g.tracked}/${g.in_view} sats` : 'No fix';
  });

  captureRadius = 50;
  readonly formatBytes = formatBytes;
  readonly Math = Math;

  async ngOnInit(): Promise<void> {
    await this.loadAll();
  }

  ngAfterViewInit(): void {
    if (!this.mapRef?.nativeElement) return;
    try {
      this.map = new MapLibreMap({
        container: this.mapRef.nativeElement,
        style: buildMapStyle(this.theme.isDarkActive(), true),
        center: [-79.38, 43.65],
        zoom: 12,
      });
      this.map.on('load', () => this.renderZones());
    } catch {
      // Headless / WebGL unavailable
    }
  }

  ngOnDestroy(): void {
    this.map?.remove();
    this.map = null;
  }

  async loadAll(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const [info, catalog, gps, geofence] = await Promise.all([
        firstValueFrom(this.http.get<CameraInfoDto>('/api/camera/info')),
        firstValueFrom(this.http.get<CameraCatalogDto>('/api/camera/settings/catalog')),
        firstValueFrom(this.http.get<CameraGpsDto>('/api/camera/gps')),
        firstValueFrom(this.http.get<CameraGeofenceDto>('/api/camera/geofence')),
      ]);
      this.info.set(info);
      this.catalog.set(catalog);
      this.gps.set(gps);
      this.geofence.set(geofence);
      this.renderZones();
    } catch (err: unknown) {
      this.error.set(
        (err as { error?: { message?: string } })?.error?.message ?? 'Camera unreachable or not configured',
      );
    } finally {
      this.loading.set(false);
    }
  }

  private updateZonesGeoJsonSource(zones: CameraGeofenceDto['zones']): void {
    if (!this.map) return;
    const features = zones.map((z) => circlePolygonGeoJson(z.lat!, z.lon!, z.radius_m ?? 50));
    const fc: GeoJsonFeatureCollection = { type: 'FeatureCollection', features };
    const existing = this.map.getSource('zones') as GeoJSONSource | undefined;
    if (existing) {
      existing.setData(fc);
      return;
    }
    this.map.addSource('zones', { type: 'geojson', data: fc });
    this.map.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', paint: { 'fill-color': '#38bdf8', 'fill-opacity': 0.2 } });
    this.map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', paint: { 'line-color': '#38bdf8', 'line-width': 2 } });
  }

  private centerMapOnZonesOrFix(zones: CameraGeofenceDto['zones']): void {
    if (!this.map) return;
    if (zones.length > 0) {
      this.map.flyTo({ center: [zones[0].lon!, zones[0].lat!], zoom: 15 });
      return;
    }
    const g = this.gps();
    if (g?.fix && g.lat != null && g.lon != null) {
      this.map.flyTo({ center: [g.lon, g.lat], zoom: 15 });
    }
  }

  private renderZones(): void {
    if (!this.map?.isStyleLoaded()) return;
    const zones = (this.geofence()?.zones ?? []).filter((z) => z.configured && z.lat !== null && z.lon !== null);
    this.updateZonesGeoJsonSource(zones);
    this.centerMapOnZonesOrFix(zones);
  }

  async updateSetting(key: string, value: number): Promise<void> {
    try {
      await firstValueFrom(this.http.post(`/api/camera/settings/${encodeURIComponent(key)}`, { value }));
      await this.loadAll();
    } catch (err: unknown) {
      this.error.set((err as { error?: { message?: string } })?.error?.message ?? 'Failed to apply setting');
    }
  }

  async toggleZone(zone: number, enabled: boolean): Promise<void> {
    try {
      this.geofence.set(
        await firstValueFrom(this.http.post<CameraGeofenceDto>(`/api/camera/geofence/${zone}`, { enabled })),
      );
      this.renderZones();
    } catch (err: unknown) {
      this.error.set((err as { error?: { message?: string } })?.error?.message ?? 'Failed to update zone');
    }
  }

  async captureZone(zone: number): Promise<void> {
    try {
      this.geofence.set(
        await firstValueFrom(
          this.http.post<CameraGeofenceDto>(`/api/camera/geofence/${zone}/capture`, {
            radius_m: this.captureRadius,
          }),
        ),
      );
      this.renderZones();
    } catch (err: unknown) {
      this.error.set((err as { error?: { message?: string } })?.error?.message ?? 'No GPS fix to capture zone');
    }
  }
}
