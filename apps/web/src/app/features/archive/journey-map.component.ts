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
} from '@angular/core';
import { buildSpeedRouteGeoJson } from '@viofosync/shared';
import { LngLatBounds, Map as MapLibreMap, Marker, type GeoJSONSource } from 'maplibre-gl';
import type { ArchiveAnomaly, ArchiveJourneyDto, ArchiveStopDto } from './map-types';
import { formatClockHm } from '../../core/format';
import { buildMapStyle } from '../../core/map-style';
import { ThemeService } from '../../core/theme.service';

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

function ensureRouteLayers(map: MapLibreMap, fc: unknown): void {
  const existing = map.getSource('routes') as GeoJSONSource | undefined;
  if (existing) {
    existing.setData(fc as never);
    return;
  }
  map.addSource('routes', { type: 'geojson', data: fc as never });
  map.addLayer({
    id: 'routes-casing',
    type: 'line',
    source: 'routes',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-width': 8, 'line-color': '#0f172a', 'line-opacity': 0.9 },
  });
  map.addLayer({
    id: 'routes-speed',
    type: 'line',
    source: 'routes',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-width': 4.5,
      'line-color': [
        'interpolate',
        ['linear'],
        ['get', 'speed_mps'],
        0, '#38bdf8',
        8, '#22c55e',
        18, '#eab308',
        28, '#ef4444',
      ],
    },
  });
}

@Component({
  selector: 'vs-journey-map',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="relative h-full w-full min-h-[200px]">
      <div #mapContainer class="vs-gesture-surface h-full w-full min-h-[200px] rounded-lg overflow-hidden border border-[var(--vs-border)]"></div>
      @if (journeys().length > 0) {
        <div class="pointer-events-none absolute top-2 left-2 z-20 flex items-center gap-2 rounded-md bg-slate-950/80 px-2 py-1 text-[10px] font-medium text-white shadow backdrop-blur-sm border border-white/15">
          <span class="inline-flex items-center gap-1"><span class="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-emerald-500 text-[8px] font-bold">S</span>Start</span>
          <span class="inline-flex items-center gap-1"><span class="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-rose-600 text-[8px] font-bold">E</span>End</span>
          <span class="inline-flex items-center gap-1"><span class="h-2.5 w-2.5 rounded-full bg-amber-400 border border-white"></span>Stop</span>
          <span class="inline-flex items-center gap-1"><span class="h-2.5 w-2.5 rounded-full bg-sky-400 border border-white"></span>Now</span>
        </div>
      }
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

  @ViewChild('mapContainer') mapContainer?: ElementRef<HTMLDivElement>;
  private map: MapLibreMap | null = null;
  private puck: Marker | null = null;
  private anomalyMarkers: Marker[] = [];
  private endpointMarkers: Marker[] = [];
  private loaded = false;
  private lastStyleKey = '';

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
    this.clearMarkers();
    this.puck?.remove();
    this.map?.remove();
    this.map = null;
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

  private renderRoutes(journeys: readonly ArchiveJourneyDto[], selectedIdx: number | null): void {
    if (!this.map) return;
    const active = selectedIdx !== null ? journeys.filter((j) => j.index === selectedIdx) : journeys;
    ensureRouteLayers(this.map, buildSpeedRouteGeoJson(active.length > 0 ? active : journeys));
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
      const el = document.createElement('div');
      el.className = 'h-3 w-3 rounded-full bg-red-500 border-2 border-white shadow cursor-pointer';
      el.style.zIndex = '5';
      el.title = `${a.kind} (${a.peak_g}g)`;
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
