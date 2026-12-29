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

export interface SpeedRouteFeatureCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    properties: { journey_index: number; speed_mps: number; ts: number };
    geometry: { type: 'LineString'; coordinates: Array<[number, number]> };
  }>;
}

export function buildSpeedRouteGeoJson(journeys: readonly ArchiveJourneyDto[]): SpeedRouteFeatureCollection {
  const features: SpeedRouteFeatureCollection['features'] = [];
  for (const j of journeys) {
    for (let i = 1; i < j.points.length; i++) {
      const a = j.points[i - 1];
      const b = j.points[i];
      features.push({
        type: 'Feature',
        properties: { journey_index: j.index, speed_mps: b.speed_mps, ts: b.ts },
        geometry: { type: 'LineString', coordinates: [[a.lon, a.lat], [b.lon, b.lat]] },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}
