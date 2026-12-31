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
  effect,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { Map as MapLibreMap, type GeoJSONSource } from 'maplibre-gl';
import type {
  CameraCatalogDto,
  CameraGeofenceDto,
  CameraGpsDto,
  CameraHdrScheduleDto,
  CameraInfoDto,
  CameraWatermarksDto,
} from '@viofosync/shared';
import { apiErrorMsg } from '../../core/format';
import { buildMapStyle, circlePolygonGeoJson, type GeoJsonFeatureCollection } from '../../core/map-style';
import { ThemeService } from '../../core/theme.service';
import { VsButtonComponent, VsMessageComponent, VsToggleComponent, VsTooltipDirective } from '../../shared/ui';
import {
  CameraGpsPanelComponent,
  CameraInfoCardsComponent,
  CameraSettingsCatalogComponent,
} from './camera-telemetry-catalog.component';
import { CameraControlsPanelComponent } from './camera-controls-panel.component';
import { CameraViewfinderComponent } from './camera-viewfinder.component';
import { VehicleProfilesComponent } from './vehicle-profiles.component';

function syncGeofenceMapLayer(map: MapLibreMap, zones: CameraGeofenceDto['zones'], gps: CameraGpsDto | null): void {
  const configured = zones.filter((z) => z.configured && z.lat !== null && z.lon !== null);
  const fc: GeoJsonFeatureCollection = {
    type: 'FeatureCollection',
    features: configured.map((z) => circlePolygonGeoJson(z.lat!, z.lon!, z.radius_m ?? 50)),
  };
  const existing = map.getSource('zones') as GeoJSONSource | undefined;
  if (existing) existing.setData(fc);
  else {
    map.addSource('zones', { type: 'geojson', data: fc });
    map.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', paint: { 'fill-color': '#38bdf8', 'fill-opacity': 0.2 } });
    map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', paint: { 'line-color': '#38bdf8', 'line-width': 2 } });
  }
  const target = configured[0] ?? (gps?.fix && gps.lat != null && gps.lon != null ? gps : null);
  if (target?.lat != null && target?.lon != null) map.flyTo({ center: [target.lon, target.lat], zoom: 15 });
}

@Component({
  selector: 'vs-camera',
  imports: [
    FormsModule,
    VsButtonComponent,
    VsMessageComponent,
    VsToggleComponent,
    VsTooltipDirective,
    VehicleProfilesComponent,
    CameraViewfinderComponent,
    CameraControlsPanelComponent,
    CameraInfoCardsComponent,
    CameraGpsPanelComponent,
    CameraSettingsCatalogComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-6xl mx-auto flex flex-col gap-4">
      <div class="flex items-center justify-between gap-2">
        <div>
          <h1 class="text-xl font-semibold">Camera Control</h1>
          <p class="text-xs text-[var(--vs-muted)]">Live device status, safe settings catalog, GPS SNR, and geofence zones</p>
        </div>
        <vs-button
          label="Refresh"
          icon="refresh"
          size="sm"
          [loading]="loading()"
          tooltip="Re-query dashcam info, settings, GPS fix, and geofence zones"
          (clicked)="loadAll()"
        />
      </div>

      <div role="status" aria-live="polite" class="empty:hidden">
        @if (loading()) {
          <div class="vs-card px-3.5 py-2.5 flex items-center gap-2.5 text-xs text-[var(--vs-muted)]">
            <progress class="vs-spinner" aria-label="Loading camera data"></progress>
            <span>
              {{
                info()
                  ? 'Refreshing live dashcam status, telemetry, and settings…'
                  : 'Connecting to dashcam and fetching status, SD storage, GPS, and settings…'
              }}
            </span>
          </div>
        }
      </div>

      @if (error()) {
        <vs-message severity="warn">{{ error() }}</vs-message>
      }

      <vs-vehicle-profiles (activeChanged)="loadAll()" />
      <vs-camera-viewfinder />

      @if (loading() && !info()) {
        <section class="flex flex-col gap-4" aria-busy="true" aria-hidden="true" inert>
          <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
            @for (_ of [1, 2, 3, 4]; track _) {
              <div class="vs-card p-3 flex flex-col gap-2">
                <div class="vs-skeleton-block h-3 w-20"></div>
                <div class="vs-skeleton-block h-6 w-28"></div>
                <div class="vs-skeleton-block h-2.5 w-24"></div>
              </div>
            }
          </div>
          <div class="vs-card p-3 flex flex-wrap gap-2">
            @for (_ of [1, 2, 3, 4]; track _) {
              <div class="vs-skeleton-block h-8 w-32 rounded-lg"></div>
            }
          </div>
        </section>
      }

      <vs-camera-info-cards [info]="info()" />
      <vs-camera-controls-panel
        [info]="info()"
        [recording]="recordingState()"
        [hdrSchedule]="hdrSchedule()"
        [watermarks]="watermarks()"
        (changed)="loadAll()"
      />

      <div class="grid lg:grid-cols-12 gap-4">
        <div class="lg:col-span-5">
          <vs-camera-gps-panel [gps]="gps()" [loading]="loading()" />
        </div>

        <div class="lg:col-span-7 vs-card p-4 flex flex-col gap-3">
          <h2 class="text-sm font-semibold">Camera Geofence Zones</h2>
          <div #geoMap class="vs-gesture-surface h-48 w-full rounded-lg overflow-hidden border border-[var(--vs-border)]"></div>
          @if (geofence()?.supported) {
            <div class="grid sm:grid-cols-3 gap-2">
              @for (z of geofence()!.zones; track z.zone) {
                <div class="vs-surface-alt rounded-lg p-2.5 flex flex-col gap-2 text-xs">
                  <div class="flex items-center justify-between">
                    <span class="font-medium">Zone {{ z.zone }}</span>
                    <vs-toggle
                      [checked]="z.enabled"
                      (checkedChange)="toggleZone(z.zone, $event)"
                      tooltip="Enable or disable this camera geofence zone"
                      [ariaLabel]="'Toggle zone ' + z.zone"
                    />
                  </div>
                  <div class="text-[var(--vs-muted)]">
                    {{ z.configured ? z.radius_m + ' m radius' : 'Not captured' }}
                  </div>
                  <div class="flex items-center gap-1">
                    <input
                      type="number"
                      [(ngModel)]="captureRadiusByZone[z.zone]"
                      min="20"
                      max="500"
                      class="vs-input flex-1"
                      vsTooltip="Geofence radius in meters (20–500 m)"
                      [attr.aria-label]="'Zone ' + z.zone + ' radius meters'"
                    />
                    <vs-button
                      label="Set"
                      size="xs"
                      tooltip="Capture the camera's current GPS position as this zone"
                      (clicked)="captureZone(z.zone)"
                    />
                  </div>
                </div>
              }
            </div>
          } @else if (loading() && !geofence()) {
            <div class="flex items-center gap-2 text-xs text-[var(--vs-muted)]">
              <progress class="vs-spinner" aria-label="Loading geofence zones"></progress>
              <span>Querying camera geofence zones…</span>
            </div>
          } @else {
            <p class="text-xs text-[var(--vs-muted)]">Geofence zones unavailable until camera responds.</p>
          }
        </div>
      </div>

      @if (loading() && !catalog()) {
        <section class="vs-card p-4 flex flex-col gap-3" aria-busy="true" aria-hidden="true" inert>
          <div class="vs-skeleton-block h-4 w-56"></div>
          <div class="grid md:grid-cols-2 lg:grid-cols-3 gap-3">
            @for (_ of [1, 2, 3, 4, 5, 6]; track _) {
              <div class="vs-surface-alt rounded-lg p-3 flex flex-col gap-2">
                <div class="vs-skeleton-block h-3 w-32"></div>
                <div class="vs-skeleton-block h-8 w-full rounded-lg"></div>
              </div>
            }
          </div>
        </section>
      }
      <vs-camera-settings-catalog [catalog]="catalog()" (settingChanged)="updateSetting($event.key, $event.value)" />
    </div>
  `,
})
export class CameraComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly theme = inject(ThemeService);

  @ViewChild('geoMap') mapRef?: ElementRef<HTMLDivElement>;
  @ViewChild(CameraViewfinderComponent) viewfinder?: CameraViewfinderComponent;
  private map: MapLibreMap | null = null;
  private lastStyleKey = '';

  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly info = signal<CameraInfoDto | null>(null);
  readonly catalog = signal<CameraCatalogDto | null>(null);
  readonly gps = signal<CameraGpsDto | null>(null);
  readonly geofence = signal<CameraGeofenceDto | null>(null);
  readonly hdrSchedule = signal<CameraHdrScheduleDto | null>(null);
  readonly watermarks = signal<CameraWatermarksDto | null>(null);
  readonly recordingState = computed(() => this.catalog()?.recording ?? null);
  captureRadiusByZone: Record<number, number> = { 1: 50, 2: 50, 3: 50 };

  constructor() {
    effect(() => {
      const dark = this.theme.isDarkActive();
      const online = this.theme.onlineMapTiles();
      const key = `${dark}:${online}`;
      if (!this.map || key === this.lastStyleKey) return;
      this.lastStyleKey = key;
      this.map.setStyle(buildMapStyle(dark, online));
      this.map.once('style.load', () => this.renderZones());
    });
  }

  async ngOnInit(): Promise<void> {
    await this.loadAll();
  }

  ngAfterViewInit(): void {
    if (!this.mapRef?.nativeElement) return;
    try {
      const dark = this.theme.isDarkActive();
      const online = this.theme.onlineMapTiles();
      this.lastStyleKey = `${dark}:${online}`;
      this.map = new MapLibreMap({
        container: this.mapRef.nativeElement,
        style: buildMapStyle(dark, online),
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
      const ov = await firstValueFrom(
        this.http.get<{
          info: CameraInfoDto;
          catalog: CameraCatalogDto;
          gps: CameraGpsDto;
          geofence: CameraGeofenceDto;
          hdr_schedule?: CameraHdrScheduleDto;
          watermarks?: CameraWatermarksDto;
        }>('/api/camera/overview'),
      );
      this.applyOverview(ov);
    } catch (err: unknown) {
      this.error.set(apiErrorMsg(err, 'Camera unreachable or not configured'));
    } finally {
      this.loading.set(false);
    }
  }

  private applyOverview(ov: {
    info: CameraInfoDto;
    catalog: CameraCatalogDto;
    gps: CameraGpsDto;
    geofence: CameraGeofenceDto;
    hdr_schedule?: CameraHdrScheduleDto;
    watermarks?: CameraWatermarksDto;
  }): void {
    this.info.set(ov.info);
    this.catalog.set(ov.catalog);
    this.gps.set(ov.gps);
    this.geofence.set(ov.geofence);
    this.hdrSchedule.set(ov.hdr_schedule ?? null);
    this.watermarks.set(ov.watermarks ?? null);
    this.seedZoneRadii(ov.geofence);
    this.renderZones();
    void this.viewfinder?.loadStatus();
  }

  private seedZoneRadii(gf: CameraGeofenceDto | null): void {
    if (!gf?.zones) return;
    for (const z of gf.zones) {
      if (z.radius_m) this.captureRadiusByZone[z.zone] = z.radius_m;
    }
  }

  private renderZones(): void {
    if (!this.map?.isStyleLoaded()) return;
    syncGeofenceMapLayer(this.map, this.geofence()?.zones ?? [], this.gps());
  }

  async updateSetting(key: string, value: number): Promise<void> {
    try {
      await firstValueFrom(this.http.post(`/api/camera/settings/${encodeURIComponent(key)}`, { value }));
      await this.loadAll();
    } catch (err: unknown) {
      this.error.set(apiErrorMsg(err, 'Failed to apply setting'));
    }
  }

  async toggleZone(zone: number, enabled: boolean): Promise<void> {
    try {
      this.geofence.set(
        await firstValueFrom(this.http.post<CameraGeofenceDto>(`/api/camera/geofence/${zone}`, { enabled })),
      );
      this.renderZones();
    } catch (err: unknown) {
      this.error.set(apiErrorMsg(err, 'Failed to update zone'));
    }
  }

  async captureZone(zone: number): Promise<void> {
    try {
      this.geofence.set(
        await firstValueFrom(
          this.http.post<CameraGeofenceDto>(`/api/camera/geofence/${zone}/capture`, {
            radius_m: this.captureRadiusByZone[zone] ?? 50,
          }),
        ),
      );
      this.renderZones();
    } catch (err: unknown) {
      this.error.set(apiErrorMsg(err, 'No GPS fix to capture zone'));
    }
  }
}
