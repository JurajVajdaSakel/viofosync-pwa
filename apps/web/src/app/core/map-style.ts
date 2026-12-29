import { setWorkerUrl, type StyleSpecification } from 'maplibre-gl';

let workerConfigured = false;
function ensureMapLibreWorker(): void {
  if (workerConfigured || typeof window === 'undefined') return;
  setWorkerUrl(`${window.location.origin}/maplibre-gl-worker.mjs`);
  workerConfigured = true;
}

/**
 * Offline-safe MapLibre GL base style (zero external CDN requests required).
 * Optionally overlays raster tiles when the user enables online geocoding/maps.
 */
export function buildMapStyle(dark: boolean, allowOnlineTiles = false): StyleSpecification {
  ensureMapLibreWorker();
  const bg = dark ? '#0f172a' : '#f1f5f9';
  const style: StyleSpecification = {
    version: 8,
    sources: {},
    layers: [
      {
        id: 'offline-bg',
        type: 'background',
        paint: { 'background-color': bg },
      },
    ],
  };

  if (allowOnlineTiles && typeof navigator !== 'undefined' && navigator.onLine) {
    style.sources['osm'] = {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      attribution: '© OpenStreetMap contributors',
    };
    style.layers.push({
      id: 'osm-layer',
      type: 'raster',
      source: 'osm',
      paint: dark ? { 'raster-brightness-max': 0.72, 'raster-saturation': -0.35 } : {},
    });
  }
  return style;
}

export interface GeoJsonFeaturePolygon {
  type: 'Feature';
  properties: Record<string, unknown>;
  geometry: {
    type: 'Polygon';
    coordinates: Array<Array<[number, number]>>;
  };
}

export interface GeoJsonFeatureCollection {
  type: 'FeatureCollection';
  features: GeoJsonFeaturePolygon[];
}

export function circlePolygonGeoJson(
  lat: number,
  lon: number,
  radiusMeters: number,
  steps = 48,
): GeoJsonFeaturePolygon {
  const coords: Array<[number, number]> = [];
  const dLat = radiusMeters / 111_320;
  const dLon = radiusMeters / (111_320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    coords.push([lon + dLon * Math.cos(theta), lat + dLat * Math.sin(theta)]);
  }
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [coords] },
  };
}
