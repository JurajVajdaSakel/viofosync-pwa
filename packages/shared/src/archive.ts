import type { CameraChannel } from './cameras.js';

export type AnomalyKind = 'hard_brake' | 'hard_accel' | 'sharp_turn' | 'impact_e';
export type PlaceGlyphKind = 'home' | 'named' | 'geocoded' | null;
export type ArchiveEventKind = 'normal' | 'parking' | 'event' | 'ro';

export interface ClipAnomalyDto {
  id: number;
  clip_id: number | null;
  queue_id: number | null;
  ts: number;
  kind: AnomalyKind;
  peak_g: number;
  speed_mps: number | null;
  lat: number | null;
  lon: number | null;
}

export interface ArchiveDayCardDto {
  day: string;
  clip_count: number;
  driving_count: number;
  parking_count: number;
  ro_count: number;
  event_count: number;
  anomaly_count: number;
  gpx_count: number;
  first_ts: number | null;
  last_ts: number | null;
  total_bytes: number;
  remote_count: number;
  geofence_skipped_count: number;
  completion_pct: number;
}

export interface ArchiveClipSlotDto {
  id: number;
  basename: string;
  camera: string;
  channel: CameraChannel;
  timestamp: number;
  duration_s: number;
  size_bytes: number;
  event_kind: ArchiveEventKind;
  locked: boolean;
  has_gpx: boolean;
  has_thumb: boolean;
  has_filmstrip: boolean;
  has_proxy: boolean;
  has_waveform: boolean;
  anomalies: ClipAnomalyDto[];
}

export interface ArchiveCaptureGroupDto {
  key_ts: number;
  kind: ArchiveEventKind;
  duration_s: number;
  slots: Partial<Record<CameraChannel, ArchiveClipSlotDto>>;
  channels: CameraChannel[];
  anomalies: ClipAnomalyDto[];
}

export interface JourneyTrackPointDto {
  ts: number;
  lat: number;
  lon: number;
  speed_mps: number;
  bearing: number;
}

export interface ArchiveStopDto {
  start_ts: number;
  end_ts: number;
  lat: number;
  lon: number;
  duration_s: number;
  label: string | null;
  place_kind: PlaceGlyphKind;
}

export interface ArchiveJourneyDto {
  index: number;
  day: string;
  start_ts: number;
  end_ts: number;
  start_lat: number;
  start_lon: number;
  end_lat: number;
  end_lon: number;
  start_label: string | null;
  end_label: string | null;
  start_place_kind: PlaceGlyphKind;
  end_place_kind: PlaceGlyphKind;
  distance_m: number;
  duration_s: number;
  max_speed_mps: number;
  avg_speed_mps: number;
  capture_keys: number[];
  anomaly_count: number;
  brake_count?: number;
  accel_count?: number;
  points: JourneyTrackPointDto[];
}

export interface JourneyListItemDto extends Omit<ArchiveJourneyDto, 'points'> {
  clip_count: number;
  preview_clip_id: number | null;
}

export interface ArchiveDayDetailDto {
  day: string;
  captures: ArchiveCaptureGroupDto[];
  journeys: ArchiveJourneyDto[];
  stops: ArchiveStopDto[];
}

export interface FilmstripMetaDto {
  frames: number;
  interval_s: number;
  tile_w: number;
  tile_h: number;
  duration_s: number;
}

export interface WaveformPeaksDto {
  clip_id: number;
  duration_s: number;
  buckets_per_sec: number;
  peaks: number[];
}

export interface SearchCaptureHitDto extends ArchiveCaptureGroupDto {
  day: string;
  place_label: string | null;
  max_speed_mps: number | null;
}

export interface GlobalSearchResultDto {
  query: string;
  total_captures: number;
  total_journeys: number;
  journeys: ArchiveJourneyDto[];
  captures: SearchCaptureHitDto[];
}

export interface AnomalyDisplayMeta {
  label: string;
  severity: 'danger' | 'warn';
  pinClass: string;
}

export interface JourneyAnomalyBadge {
  label: string;
  severity: 'danger' | 'warn';
  tooltip: string;
}

const ANOMALY_META_MAP: Record<AnomalyKind, AnomalyDisplayMeta> = {
  hard_brake: { label: 'Hard Brake', severity: 'danger', pinClass: 'bg-red-500' },
  impact_e: { label: 'Impact', severity: 'danger', pinClass: 'bg-red-500' },
  sharp_turn: { label: 'Sharp Turn', severity: 'warn', pinClass: 'bg-amber-400' },
  hard_accel: { label: 'Hard Accel', severity: 'warn', pinClass: 'bg-amber-400' },
};

const ANOMALY_PRIORITY: readonly AnomalyKind[] = ['impact_e', 'hard_brake', 'hard_accel', 'sharp_turn'];

export function anomalyDisplayMeta(kind: AnomalyKind): AnomalyDisplayMeta {
  return ANOMALY_META_MAP[kind];
}

export function formatAnomalyTooltip(a: Pick<ClipAnomalyDto, 'kind' | 'peak_g'>): string {
  const meta = anomalyDisplayMeta(a.kind);
  return `${meta.label}${Number.isFinite(a.peak_g) ? ` ${a.peak_g.toFixed(2)}g` : ''}`;
}

function countBadge(
  count: number,
  singular: string,
  plural: string,
  labelText: string,
  severity: 'danger' | 'warn',
): JourneyAnomalyBadge {
  const noun = count === 1 ? singular : plural;
  return {
    label: `${count} ${labelText}`,
    severity,
    tooltip: `${count} ${noun} detected`,
  };
}

export function journeyAnomalyBadges(
  j: Pick<ArchiveJourneyDto, 'anomaly_count' | 'brake_count' | 'accel_count'>,
  compact = false,
): JourneyAnomalyBadge[] {
  if (j.anomaly_count <= 0) return [];
  if (j.brake_count === undefined && j.accel_count === undefined) {
    return [
      {
        label: `${j.anomaly_count} ${j.anomaly_count === 1 ? 'event' : 'events'}`,
        severity: 'warn',
        tooltip: 'Detected GPS driving anomalies',
      },
    ];
  }
  const brakes = j.brake_count ?? 0;
  const accels = j.accel_count ?? 0;
  const other = Math.max(0, j.anomaly_count - brakes - accels);
  const badges: JourneyAnomalyBadge[] = [];
  if (brakes > 0) {
    badges.push(countBadge(brakes, 'hard-braking event', 'hard-braking events', compact ? 'brake' : 'hard brake', 'danger'));
  }
  if (accels > 0) {
    badges.push(countBadge(accels, 'hard-acceleration event', 'hard-acceleration events', compact ? 'accel' : 'hard accel', 'warn'));
  }
  if (other > 0) {
    badges.push(countBadge(other, 'other driving anomaly', 'other driving anomalies', other === 1 ? 'alert' : 'alerts', 'warn'));
  }
  return badges;
}

export function summarizeCaptureAnomalies(anomalies: readonly ClipAnomalyDto[]): JourneyAnomalyBadge[] {
  if (anomalies.length === 0) return [];
  const grouped = new Map<AnomalyKind, ClipAnomalyDto[]>();
  for (const a of anomalies) {
    const bucket = grouped.get(a.kind);
    if (bucket) bucket.push(a);
    else grouped.set(a.kind, [a]);
  }
  const badges: JourneyAnomalyBadge[] = [];
  for (const kind of ANOMALY_PRIORITY) {
    const items = grouped.get(kind);
    if (!items || items.length === 0) continue;
    const meta = anomalyDisplayMeta(kind);
    badges.push({
      label: items.length > 1 ? `${items.length} ${meta.label}` : meta.label,
      severity: meta.severity,
      tooltip: items.map((a) => formatAnomalyTooltip(a)).join(', '),
    });
  }
  return badges;
}

export interface ContinuousRouteFeatureCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    properties: { journey_index: number; avg_speed_mps: number };
    geometry: { type: 'LineString'; coordinates: Array<[number, number]> };
  }>;
}

export interface SpeedRouteFeatureCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    properties: { journey_index: number; speed_mps: number; ts: number };
    geometry: { type: 'LineString'; coordinates: Array<[number, number]> };
  }>;
}

function quantizeSpeedBucket(speedMps: number): number {
  const clamped = Number.isFinite(speedMps) ? Math.min(28, Math.max(0, speedMps)) : 0;
  return Math.round(clamped / 2) * 2;
}

export function buildContinuousRouteGeoJson(journeys: readonly ArchiveJourneyDto[]): ContinuousRouteFeatureCollection {
  const features: ContinuousRouteFeatureCollection['features'] = [];
  for (const j of journeys) {
    const coordinates: Array<[number, number]> = [];
    for (const p of j.points) {
      const prev = coordinates[coordinates.length - 1];
      if (prev && prev[0] === p.lon && prev[1] === p.lat) continue;
      coordinates.push([p.lon, p.lat]);
    }
    if (coordinates.length < 2) continue;
    features.push({
      type: 'Feature',
      properties: { journey_index: j.index, avg_speed_mps: j.avg_speed_mps },
      geometry: { type: 'LineString', coordinates },
    });
  }
  return { type: 'FeatureCollection', features };
}

function coalesceJourneySpeedRuns(j: ArchiveJourneyDto): SpeedRouteFeatureCollection['features'] {
  const out: SpeedRouteFeatureCollection['features'] = [];
  let runBucket: number | null = null;
  let runTs = 0;
  let runCoords: Array<[number, number]> = [];

  const flush = (): void => {
    if (runBucket !== null && runCoords.length >= 2) {
      out.push({
        type: 'Feature',
        properties: { journey_index: j.index, speed_mps: runBucket, ts: runTs },
        geometry: { type: 'LineString', coordinates: runCoords },
      });
    }
    runBucket = null;
    runCoords = [];
  };

  for (let i = 1; i < j.points.length; i++) {
    const a = j.points[i - 1];
    const b = j.points[i];
    if (a.lon === b.lon && a.lat === b.lat) continue;
    const bucket = quantizeSpeedBucket(b.speed_mps);
    if (runBucket === bucket) {
      const prev = runCoords[runCoords.length - 1];
      if (!prev || prev[0] !== b.lon || prev[1] !== b.lat) runCoords.push([b.lon, b.lat]);
      continue;
    }
    flush();
    runBucket = bucket;
    runTs = b.ts;
    runCoords = [[a.lon, a.lat], [b.lon, b.lat]];
  }
  flush();
  return out;
}

export function buildSpeedRouteGeoJson(journeys: readonly ArchiveJourneyDto[]): SpeedRouteFeatureCollection {
  const features: SpeedRouteFeatureCollection['features'] = [];
  for (const j of journeys) {
    features.push(...coalesceJourneySpeedRuns(j));
  }
  return { type: 'FeatureCollection', features };
}
