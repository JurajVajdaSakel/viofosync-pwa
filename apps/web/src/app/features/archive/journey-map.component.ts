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
import { Map as MapLibreMap, Marker, type GeoJSONSource } from 'maplibre-gl';
import type { ArchiveAnomaly, ArchiveJourneyDto, ArchiveStopDto } from './map-types';
import { buildMapStyle } from '../../core/map-style';
import { ThemeService } from '../../core/theme.service';

@Component({
  selector: 'vs-journey-map',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div #mapContainer class="vs-gesture-surface h-full w-full min-h-[220px] rounded-lg overflow-hidden border border-[var(--vs-border)]"></div>`,
})
export class JourneyMapComponent implements AfterViewInit, OnDestroy {
  private readonly theme = inject(ThemeService);

  readonly journeys = input<readonly ArchiveJourneyDto[]>([]);
  readonly stops = input<readonly ArchiveStopDto[]>([]);
  readonly anomalies = input<readonly ArchiveAnomaly[]>([]);
  readonly currentTs = input<number | null>(null);
  readonly seekTimestamp = output<number>();

  @ViewChild('mapContainer') mapContainer?: ElementRef<HTMLDivElement>;
  private map: MapLibreMap | null = null;
  private puck: Marker | null = null;
  private anomalyMarkers: Marker[] = [];
  private loaded = false;

  constructor() {
    effect(() => {
      const _j = this.journeys();
      const _s = this.stops();
      const _a = this.anomalies();
      if (this.loaded) {
        this.renderRoutes(_j);
        this.renderStopsAndAnomalies(_s, _a);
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
      this.map = new MapLibreMap({
        container: this.mapContainer.nativeElement,
        style: buildMapStyle(this.theme.isDarkActive(), true),
        center: [-79.38, 43.65],
        zoom: 12,
      });
      this.map.on('load', () => {
        this.loaded = true;
        this.renderRoutes(this.journeys());
        this.renderStopsAndAnomalies(this.stops(), this.anomalies());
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
  }

  private renderRoutes(journeys: readonly ArchiveJourneyDto[]): void {
    if (!this.map) return;
    const fc = buildSpeedRouteGeoJson(journeys);
    const existing = this.map.getSource('routes') as GeoJSONSource | undefined;
    if (existing) {
      existing.setData(fc as never);
    } else {
      this.map.addSource('routes', { type: 'geojson', data: fc as never });
      this.map.addLayer({
        id: 'routes-speed',
        type: 'line',
        source: 'routes',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-width': 4,
          'line-color': [
            'interpolate',
            ['linear'],
            ['get', 'speed_mps'],
            0, '#64748b',
            8, '#22c55e',
            18, '#eab308',
            28, '#ef4444',
          ],
        },
      });
    }
    const first = journeys[0]?.points[0];
    if (first) this.map.flyTo({ center: [first.lon, first.lat], zoom: 13 });
  }

  private renderStopsAndAnomalies(stops: readonly ArchiveStopDto[], anomalies: readonly ArchiveAnomaly[]): void {
    this.clearMarkers();
    if (!this.map) return;
    for (const s of stops) {
      const el = document.createElement('div');
      el.className = s.place_kind === 'home'
        ? 'h-3 w-3 rounded-sm bg-emerald-400 border-2 border-white shadow cursor-pointer'
        : 'h-2.5 w-2.5 rounded-full bg-amber-400 border-2 border-white shadow cursor-pointer';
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
