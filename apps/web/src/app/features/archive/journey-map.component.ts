import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  ViewChild,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  anomalyDisplayMeta,
  buildContinuousRouteGeoJson,
  buildSpeedRouteGeoJson,
  formatAnomalyTooltip,
} from '@viofosync/shared';
import { LngLatBounds, Map as MapLibreMap, Marker, type GeoJSONSource } from 'maplibre-gl';
import type { ArchiveAnomaly, ArchiveJourneyDto, ArchiveStopDto } from './map-types';
import { MAX_GRADIENT_JOURNEYS, buildJourneyGradientRoute, speedColorExpression } from './route-gradient';
import { formatClockHm } from '../../core/format';
import { buildMapStyle } from '../../core/map-style';
import { ThemeService } from '../../core/theme.service';
import { VsIconComponent, VsTooltipDirective } from '../../shared/ui';

const ENDPOINT_OFFSETS: ReadonlyArray<[number, number]> = [
  [0, 0],
  [-13, 0],
  [13, 0],
  [0, -13],
  [0, 13],
  [-11, -11],
  [11, 11],
];

function nextMarkerOffset(placed: Array<[number, number]>, lon: number, lat: number): [number, number] {
  let collisions = 0;
  for (const [px, py] of placed) {
    if (Math.abs(lon - px) < 0.0008 && Math.abs(lat - py) < 0.0008) collisions += 1;
  }
  placed.push([lon, lat]);
  return ENDPOINT_OFFSETS[Math.min(collisions, ENDPOINT_OFFSETS.length - 1)];
}

function makeEndpointEl(
  text: string,
  colorClass: string,
  title: string,
  onClick: () => void,
): HTMLDivElement {
  const el = document.createElement('div');
  el.className = `h-6 w-6 rounded-full ${colorClass} text-white border-2 border-white shadow-lg flex items-center justify-center text-[10px] font-bold cursor-pointer`;
  el.style.zIndex = '10';
  el.textContent = text;
  el.title = title;
  el.addEventListener('click', (ev) => {
    ev.stopPropagation();
    onClick();
  });
  return el;
}

function fitBoundsForJourneys(
  map: MapLibreMap,
  journeys: readonly ArchiveJourneyDto[],
  selectedIdx: number | null,
): void {
  const focus =
    selectedIdx !== null
      ? journeys.filter((j) => j.index === selectedIdx)
      : journeys;
  const pts = (focus.length > 0 ? focus : journeys).flatMap((j) => j.points);
  if (pts.length === 0) return;
  if (pts.length === 1) {
    map.flyTo({ center: [pts[0].lon, pts[0].lat], zoom: 14, duration: 300 });
    return;
  }
  const bounds = new LngLatBounds();
  for (const p of pts) bounds.extend([p.lon, p.lat]);
  map.fitBounds(bounds, { padding: 40, maxZoom: 15, duration: 400 });
}

const CASING_SOURCE_ID = 'routes-casing-src';
const CASING_LAYER_ID = 'routes-casing';
const BASE_LAYER_ID = 'routes-base';
const SPEED_SOURCE_ID = 'routes-speed-src';
const SPEED_LAYER_ID = 'routes-speed';

function ensureCasingLayer(map: MapLibreMap, continuousFc: unknown): void {
  const existing = map.getSource(CASING_SOURCE_ID) as GeoJSONSource | undefined;
  if (existing) {
    existing.setData(continuousFc as never);
    return;
  }
  map.addSource(CASING_SOURCE_ID, { type: 'geojson', data: continuousFc as never });
  map.addLayer({
    id: CASING_LAYER_ID,
    type: 'line',
    source: CASING_SOURCE_ID,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-width': 8, 'line-color': '#0f172a', 'line-opacity': 0.9 },
  });
}

@Component({
  selector: 'vs-journey-map',
  imports: [VsIconComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      #mapWrapper
      [class]="
        fallbackFullscreen()
          ? 'fixed inset-0 z-50 h-dvh w-dvw bg-[var(--vs-bg)] p-2'
          : 'relative h-full w-full min-h-[200px]'
      "
    >
      <div #mapContainer class="vs-gesture-surface h-full w-full min-h-[200px] rounded-lg overflow-hidden border border-[var(--vs-border)]"></div>
      @if (journeys().length > 0) {
        <div class="pointer-events-none absolute top-2 left-2 z-20 flex items-center gap-2 rounded-md bg-slate-950/80 px-2 py-1 text-[10px] font-medium text-white shadow backdrop-blur-sm border border-white/15">
          <span class="inline-flex items-center gap-1"><span class="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-emerald-500 text-[8px] font-bold">S</span>Start</span>
          <span class="inline-flex items-center gap-1"><span class="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-rose-600 text-[8px] font-bold">E</span>End</span>
          <span class="inline-flex items-center gap-1"><span class="h-2.5 w-2.5 rounded-full bg-amber-400 border border-white"></span>Stop</span>
          <span class="inline-flex items-center gap-1"><span class="h-2.5 w-2.5 rounded-full bg-sky-400 border border-white"></span>Now</span>
        </div>
      }
      <div class="absolute top-2 right-2 z-20 flex items-center gap-1">
        @if (journeys().length > 0) {
          <button
            type="button"
            class="h-7 w-7 rounded-md bg-slate-950/80 hover:bg-slate-900 text-white border border-white/15 shadow backdrop-blur-sm flex items-center justify-center cursor-pointer"
            vsTooltip="Fit entire route in view"
            aria-label="Fit route in view"
            (click)="fitRoute()"
          >
            <vs-icon name="locate" [size]="14" />
          </button>
        }
        <button
          type="button"
          class="h-7 w-7 rounded-md bg-slate-950/80 hover:bg-slate-900 text-white border border-white/15 shadow backdrop-blur-sm flex items-center justify-center cursor-pointer"
          [vsTooltip]="expanded() ? 'Exit enlarged map (Esc)' : 'Enlarge map to fullscreen'"
          [attr.aria-label]="expanded() ? 'Exit fullscreen map' : 'Enlarge map'"
          (click)="toggleFullscreen()"
        >
          <vs-icon [name]="expanded() ? 'minimize' : 'maximize'" [size]="14" />
        </button>
      </div>
    </div>
  `,
})
export class JourneyMapComponent implements AfterViewInit, OnDestroy {
  private readonly theme = inject(ThemeService);

  readonly journeys = input<readonly ArchiveJourneyDto[]>([]);
  readonly stops = input<readonly ArchiveStopDto[]>([]);
  readonly anomalies = input<readonly ArchiveAnomaly[]>([]);
  readonly selectedJourneyIndex = input<number | null>(null);
  readonly currentTs = input<number | null>(null);
  readonly seekTimestamp = output<number>();

  @ViewChild('mapWrapper') mapWrapper?: ElementRef<HTMLDivElement>;
  @ViewChild('mapContainer') mapContainer?: ElementRef<HTMLDivElement>;
  readonly expanded = signal(false);
  readonly fallbackFullscreen = signal(false);
  private map: MapLibreMap | null = null;
  private puck: Marker | null = null;
  private anomalyMarkers: Marker[] = [];
  private endpointMarkers: Marker[] = [];
  private gradientLayerIds: string[] = [];
  private gradientSourceIds: string[] = [];
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private loaded = false;
  private lastStyleKey = '';

  private readonly onFullscreenChange = (): void => {
    const wrapper = this.mapWrapper?.nativeElement;
    if (!wrapper) return;
    const isNative = document.fullscreenElement === wrapper;
    if (isNative) {
      this.expanded.set(true);
      this.fallbackFullscreen.set(false);
    } else if (!this.fallbackFullscreen()) {
      this.expanded.set(false);
    }
    this.scheduleResizeAndFit();
  };

  private readonly onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape' && this.fallbackFullscreen()) {
      this.fallbackFullscreen.set(false);
      this.expanded.set(false);
      this.scheduleResizeAndFit();
    }
  };

  constructor() {
    effect(() => {
      const dark = this.theme.isDarkActive();
      const online = this.theme.onlineMapTiles();
      const key = `${dark}:${online}`;
      if (!this.map || key === this.lastStyleKey) return;
      this.lastStyleKey = key;
      this.loaded = false;
      this.map.setStyle(buildMapStyle(dark, online));
      this.map.once('style.load', () => {
        this.loaded = true;
        this.gradientLayerIds = [];
        this.gradientSourceIds = [];
        this.puck?.remove();
        this.puck = null;
        this.renderRoutes(this.journeys(), this.selectedJourneyIndex());
        this.renderStopsAndAnomalies(this.stops(), this.anomalies(), this.journeys(), this.selectedJourneyIndex());
        this.updatePuck(this.currentTs());
      });
    });
    effect(() => {
      const j = this.journeys();
      const s = this.stops();
      const a = this.anomalies();
      const sel = this.selectedJourneyIndex();
      if (this.loaded) {
        this.renderRoutes(j, sel);
        this.renderStopsAndAnomalies(s, a, j, sel);
      }
    });
    effect(() => {
      const ts = this.currentTs();
      if (this.loaded) this.updatePuck(ts);
    });
  }

  ngAfterViewInit(): void {
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    window.addEventListener('keydown', this.onKeyDown);
    if (!this.mapContainer?.nativeElement) return;
    try {
      const dark = this.theme.isDarkActive();
      const online = this.theme.onlineMapTiles();
      this.lastStyleKey = `${dark}:${online}`;
      this.map = new MapLibreMap({
        container: this.mapContainer.nativeElement,
        style: buildMapStyle(dark, online),
        center: [-79.38, 43.65],
        zoom: 11,
      });
      this.map.on('load', () => {
        this.loaded = true;
        this.renderRoutes(this.journeys(), this.selectedJourneyIndex());
        this.renderStopsAndAnomalies(this.stops(), this.anomalies(), this.journeys(), this.selectedJourneyIndex());
        this.updatePuck(this.currentTs());
      });
      this.map.on('click', (ev) => this.handleMapClick(ev.lngLat.lat, ev.lngLat.lng));
    } catch {
      // Headless / WebGL unavailable
    }
  }

  ngOnDestroy(): void {
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    window.removeEventListener('keydown', this.onKeyDown);
    if (this.resizeTimer !== null) {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
    }
    this.gradientLayerIds = [];
    this.gradientSourceIds = [];
    this.clearMarkers();
    this.puck?.remove();
    this.map?.remove();
    this.map = null;
  }

  fitRoute(): void {
    if (this.map) fitBoundsForJourneys(this.map, this.journeys(), this.selectedJourneyIndex());
  }

  async toggleFullscreen(): Promise<void> {
    const wrapper = this.mapWrapper?.nativeElement;
    if (!wrapper) return;
    if (this.expanded()) {
      if (document.fullscreenElement === wrapper && document.exitFullscreen) {
        try {
          await document.exitFullscreen();
          return;
        } catch {
          // Fall through to clear state
        }
      }
      this.fallbackFullscreen.set(false);
      this.expanded.set(false);
      this.scheduleResizeAndFit();
      return;
    }
    if (wrapper.requestFullscreen) {
      try {
        await wrapper.requestFullscreen();
        this.fallbackFullscreen.set(false);
        this.expanded.set(true);
        return;
      } catch {
        // Fallback to viewport-fixed modal on Safari/standalone PWA
      }
    }
    this.fallbackFullscreen.set(true);
    this.expanded.set(true);
    this.scheduleResizeAndFit();
  }

  private scheduleResizeAndFit(): void {
    const run = (): void => {
      this.map?.resize();
      if (this.map) fitBoundsForJourneys(this.map, this.journeys(), this.selectedJourneyIndex());
    };
    requestAnimationFrame(run);
    if (this.resizeTimer !== null) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = null;
      run();
    }, 120);
  }

  private clearDynamicAndFallbackLayers(map: MapLibreMap): void {
    for (const id of this.gradientLayerIds) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    for (const id of this.gradientSourceIds) {
      if (map.getSource(id)) map.removeSource(id);
    }
    this.gradientLayerIds = [];
    this.gradientSourceIds = [];
    if (map.getLayer(SPEED_LAYER_ID)) map.removeLayer(SPEED_LAYER_ID);
    if (map.getLayer(BASE_LAYER_ID)) map.removeLayer(BASE_LAYER_ID);
    if (map.getSource(SPEED_SOURCE_ID)) map.removeSource(SPEED_SOURCE_ID);
  }

  private clearMarkers(): void {
    for (const m of this.anomalyMarkers) m.remove();
    this.anomalyMarkers = [];
    for (const m of this.endpointMarkers) m.remove();
    this.endpointMarkers = [];
  }

  private renderEndpoints(journeys: readonly ArchiveJourneyDto[], selectedIdx: number | null): void {
    for (const m of this.endpointMarkers) m.remove();
    this.endpointMarkers = [];
    if (!this.map) return;
    const displayed = selectedIdx !== null ? journeys.filter((j) => j.index === selectedIdx) : journeys;
    const active = displayed.length > 0 ? displayed : journeys;
    const multi = active.length > 1;
    const placed: Array<[number, number]> = [];
    for (const j of active) {
      const suffix = multi ? String(j.index + 1) : '';
      const startOff = nextMarkerOffset(placed, j.start_lon, j.start_lat);
      const startEl = makeEndpointEl(
        `S${suffix}`,
        'bg-emerald-500',
        `Start: ${j.start_label || 'Start'} (${formatClockHm(j.start_ts)})`,
        () => this.seekTimestamp.emit(j.start_ts),
      );
      this.endpointMarkers.push(
        new Marker({ element: startEl, offset: startOff }).setLngLat([j.start_lon, j.start_lat]).addTo(this.map),
      );

      const endOff = nextMarkerOffset(placed, j.end_lon, j.end_lat);
      const endEl = makeEndpointEl(
        `E${suffix}`,
        'bg-rose-600',
        `End: ${j.end_label || 'End'} (${formatClockHm(j.end_ts)})`,
        () => this.seekTimestamp.emit(j.end_ts),
      );
      this.endpointMarkers.push(
        new Marker({ element: endEl, offset: endOff }).setLngLat([j.end_lon, j.end_lat]).addTo(this.map),
      );
    }
  }

  private addGradientRouteLayers(map: MapLibreMap, displayed: readonly ArchiveJourneyDto[]): void {
    for (let pos = 0; pos < displayed.length; pos++) {
      const grad = buildJourneyGradientRoute(displayed[pos]);
      if (!grad) continue;
      const srcId = `routes-grad-src-${pos}-${grad.journeyIndex}`;
      const layerId = `routes-grad-${pos}-${grad.journeyIndex}`;
      map.addSource(srcId, { type: 'geojson', lineMetrics: true, data: grad.feature as never });
      map.addLayer({
        id: layerId,
        type: 'line',
        source: srcId,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-width': 4.5, 'line-gradient': grad.gradientExpression as never },
      });
      this.gradientSourceIds.push(srcId);
      this.gradientLayerIds.push(layerId);
    }
  }

  private addFallbackRouteLayers(map: MapLibreMap, displayed: readonly ArchiveJourneyDto[]): void {
    map.addLayer({
      id: BASE_LAYER_ID,
      type: 'line',
      source: CASING_SOURCE_ID,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-width': 4.5, 'line-color': speedColorExpression('avg_speed_mps') as never },
    });
    map.addSource(SPEED_SOURCE_ID, { type: 'geojson', data: buildSpeedRouteGeoJson(displayed) as never });
    map.addLayer({
      id: SPEED_LAYER_ID,
      type: 'line',
      source: SPEED_SOURCE_ID,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-width': 4.5, 'line-color': speedColorExpression('speed_mps') as never },
    });
  }

  private renderRoutes(journeys: readonly ArchiveJourneyDto[], selectedIdx: number | null): void {
    if (!this.map) return;
    const active = selectedIdx !== null ? journeys.filter((j) => j.index === selectedIdx) : journeys;
    const displayed = active.length > 0 ? active : journeys;

    ensureCasingLayer(this.map, buildContinuousRouteGeoJson(displayed));
    this.clearDynamicAndFallbackLayers(this.map);

    if (displayed.length > 0) {
      if (displayed.length <= MAX_GRADIENT_JOURNEYS) {
        this.addGradientRouteLayers(this.map, displayed);
      } else {
        this.addFallbackRouteLayers(this.map, displayed);
      }
    }

    this.renderEndpoints(journeys, selectedIdx);
    fitBoundsForJourneys(this.map, journeys, selectedIdx);
  }

  private renderStopsAndAnomalies(
    stops: readonly ArchiveStopDto[],
    anomalies: readonly ArchiveAnomaly[],
    journeys: readonly ArchiveJourneyDto[],
    selectedIdx: number | null,
  ): void {
    for (const m of this.anomalyMarkers) m.remove();
    this.anomalyMarkers = [];
    if (!this.map) return;
    const focused = selectedIdx !== null ? journeys.find((j) => j.index === selectedIdx) : undefined;
    const visibleStops = focused
      ? stops.filter((s) => s.end_ts >= focused.start_ts - 300 && s.start_ts <= focused.end_ts + 300)
      : stops;
    for (const s of visibleStops) {
      const el = document.createElement('div');
      el.className = s.place_kind === 'home'
        ? 'h-3 w-3 rounded-sm bg-emerald-400 border-2 border-white shadow cursor-pointer'
        : 'h-2.5 w-2.5 rounded-full bg-amber-400 border-2 border-white shadow cursor-pointer';
      el.style.zIndex = '5';
      el.title = s.label || `Stop (${Math.round(s.duration_s / 60)}m)`;
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.seekTimestamp.emit(s.start_ts);
      });
      this.anomalyMarkers.push(new Marker({ element: el }).setLngLat([s.lon, s.lat]).addTo(this.map));
    }
    for (const a of anomalies) {
      if (a.lat === null || a.lon === null) continue;
      const meta = anomalyDisplayMeta(a.kind);
      const el = document.createElement('div');
      el.className = `h-3 w-3 rounded-full ${meta.pinClass} border-2 border-white shadow cursor-pointer`;
      el.style.zIndex = '5';
      el.title = formatAnomalyTooltip(a);
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.seekTimestamp.emit(a.ts);
      });
      this.anomalyMarkers.push(new Marker({ element: el }).setLngLat([a.lon, a.lat]).addTo(this.map));
    }
  }

  private updatePuck(ts: number | null): void {
    if (!this.map || ts === null) return;
    const allPts = this.journeys().flatMap((j) => j.points);
    if (allPts.length === 0) return;
    let nearest = allPts[0];
    let best = Math.abs(nearest.ts - ts);
    for (const p of allPts) {
      const d = Math.abs(p.ts - ts);
      if (d < best) {
        best = d;
        nearest = p;
      }
    }
    if (!this.puck) {
      const el = document.createElement('div');
      el.className = 'h-3.5 w-3.5 rounded-full bg-sky-400 border-2 border-white shadow';
      el.style.zIndex = '20';
      this.puck = new Marker({ element: el }).setLngLat([nearest.lon, nearest.lat]).addTo(this.map);
    } else {
      this.puck.setLngLat([nearest.lon, nearest.lat]);
    }
  }

  private handleMapClick(lat: number, lon: number): void {
    const allPts = this.journeys().flatMap((j) => j.points);
    if (allPts.length === 0) return;
    let nearest = allPts[0];
    let best = Infinity;
    for (const p of allPts) {
      const d = Math.hypot(p.lat - lat, p.lon - lon);
      if (d < best) {
        best = d;
        nearest = p;
      }
    }
    if (best < 0.01) this.seekTimestamp.emit(nearest.ts);
  }
}
