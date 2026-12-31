import fs from 'node:fs';
import { XMLParser } from 'fast-xml-parser';
import type { AnomalyKind, ArchiveJourneyDto, ArchiveStopDto, JourneyTrackPointDto } from '@viofosync/shared';
import { filterSpatialOutliers, haversineMeters, rebaseToFilenameClock, type GpsPoint } from './mp4-gps.js';

const STOP_RADIUS_M = 50;
const MIN_STOP_DURATION_S = 300;
const MIN_DEPARTURE_DURATION_S = 60;
const MIN_JOURNEY_DISTANCE_M = 200;
const SESSION_GAP_S = 1800;

const gpxParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: true,
});

function parseIsoSeconds(raw: string | undefined): number | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function collectTrkpts(node: unknown, out: Array<Record<string, unknown>>): void {
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  if ('trkpt' in obj) {
    const val = obj.trkpt;
    if (Array.isArray(val)) out.push(...(val as Array<Record<string, unknown>>));
    else if (val && typeof val === 'object') out.push(val as Record<string, unknown>);
  }
  for (const val of Object.values(obj)) {
    if (Array.isArray(val)) {
      for (const item of val) collectTrkpts(item, out);
    } else if (val && typeof val === 'object') {
      collectTrkpts(val, out);
    }
  }
}

const MAX_GPX_CACHE_ENTRIES = 600;
const GPX_PARSE_CACHE = new Map<string, { mtimeMs: number; points: GpsPoint[] }>();

function readRawGpxPointsCached(gpxPath: string): GpsPoint[] {
  const mtimeMs = fs.statSync(gpxPath).mtimeMs;
  const hit = GPX_PARSE_CACHE.get(gpxPath);
  if (hit && hit.mtimeMs === mtimeMs) {
    return hit.points;
  }
  const xml = fs.readFileSync(gpxPath, 'utf8');
  const parsed = gpxParser.parse(xml) as { gpx?: unknown };
  const trkpts: Array<Record<string, unknown>> = [];
  collectTrkpts(parsed?.gpx, trkpts);
  const raw: GpsPoint[] = [];
  for (const pt of trkpts) {
    const lat = Number(pt['@_lat']);
    const lon = Number(pt['@_lon']);
    const ts = parseIsoSeconds(typeof pt.time === 'string' ? pt.time : undefined);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || ts === null) continue;
    const speedMps = Number.isFinite(Number(pt.speed)) ? Math.max(0, Number(pt.speed)) : 0;
    const bearing = Number.isFinite(Number(pt.course)) ? Number(pt.course) : 0;
    raw.push({ ts, lat, lon, speedMps, bearing });
  }
  if (GPX_PARSE_CACHE.size >= MAX_GPX_CACHE_ENTRIES) {
    const oldestKey = GPX_PARSE_CACHE.keys().next().value;
    if (oldestKey !== undefined) GPX_PARSE_CACHE.delete(oldestKey);
  }
  GPX_PARSE_CACHE.set(gpxPath, { mtimeMs, points: raw });
  return raw;
}

export function parseGpxFile(gpxPath: string, filenameUtcWallTs: number | null = null): GpsPoint[] {
  if (!fs.existsSync(gpxPath)) return [];
  try {
    const raw = readRawGpxPointsCached(gpxPath);
    return filterSpatialOutliers(rebaseToFilenameClock(raw, filenameUtcWallTs));
  } catch {
    return [];
  }
}

export function splitOnTimeGaps(points: readonly GpsPoint[], maxGapS = SESSION_GAP_S): GpsPoint[][] {
  if (points.length === 0) return [];
  const chunks: GpsPoint[][] = [[points[0]]];
  for (let i = 1; i < points.length; i++) {
    const prev = chunks[chunks.length - 1][chunks[chunks.length - 1].length - 1];
    if (points[i].ts - prev.ts > maxGapS) chunks.push([points[i]]);
    else chunks[chunks.length - 1].push(points[i]);
  }
  return chunks;
}

export interface DetectedStop {
  startTs: number;
  endTs: number;
  lat: number;
  lon: number;
  durationS: number;
}

function summarizeStop(points: readonly GpsPoint[], startTs: number, endTs: number): DetectedStop {
  const n = Math.max(1, points.length);
  const lat = points.reduce((s, p) => s + p.lat, 0) / n;
  const lon = points.reduce((s, p) => s + p.lon, 0) / n;
  return { startTs, endTs, lat, lon, durationS: endTs - startTs };
}

interface StopState {
  stationary: boolean;
  anchor: GpsPoint;
  candStart: number;
  candPts: GpsPoint[];
  confEnd: number;
  depStart: number | null;
}

function resetCandidate(state: StopState, p: GpsPoint): void {
  state.stationary = false;
  state.anchor = p;
  state.candStart = p.ts;
  state.candPts = [p];
  state.depStart = null;
}

function stepStopState(state: StopState, p: GpsPoint, stops: DetectedStop[]): void {
  const inside = haversineMeters(state.anchor.lat, state.anchor.lon, p.lat, p.lon) <= STOP_RADIUS_M;
  if (!state.stationary) {
    if (!inside) {
      resetCandidate(state, p);
      return;
    }
    state.candPts.push(p);
    if (p.ts - state.candStart >= MIN_STOP_DURATION_S) {
      state.stationary = true;
      state.confEnd = p.ts;
      state.depStart = null;
    }
    return;
  }
  if (inside) {
    state.candPts.push(p);
    state.confEnd = p.ts;
    state.depStart = null;
    return;
  }
  state.depStart ??= p.ts;
  if (p.ts - state.depStart >= MIN_DEPARTURE_DURATION_S) {
    stops.push(summarizeStop(state.candPts, state.candStart, state.confEnd));
    resetCandidate(state, p);
  }
}

export function detectStops(points: readonly GpsPoint[]): DetectedStop[] {
  if (points.length < 2) return [];
  const stops: DetectedStop[] = [];
  const state: StopState = {
    stationary: false,
    anchor: points[0],
    candStart: points[0].ts,
    candPts: [points[0]],
    confEnd: points[0].ts,
    depStart: null,
  };
  for (let i = 1; i < points.length; i++) stepStopState(state, points[i], stops);
  if (state.stationary) stops.push(summarizeStop(state.candPts, state.candStart, state.confEnd));
  return stops;
}

function buildSpans(points: readonly GpsPoint[], stops: readonly DetectedStop[]): Array<[number, number]> {
  if (stops.length === 0) return [[points[0].ts, points[points.length - 1].ts]];
  const spans: Array<[number, number]> = [];
  if (stops[0].startTs > points[0].ts) spans.push([points[0].ts, stops[0].startTs]);
  for (let i = 0; i < stops.length - 1; i++) spans.push([stops[i].endTs, stops[i + 1].startTs]);
  if (stops[stops.length - 1].endTs < points[points.length - 1].ts) {
    spans.push([stops[stops.length - 1].endTs, points[points.length - 1].ts]);
  }
  return spans;
}

function toTrackPoints(pts: readonly GpsPoint[]): JourneyTrackPointDto[] {
  return pts.map((p) => ({ ts: p.ts, lat: p.lat, lon: p.lon, speed_mps: p.speedMps, bearing: p.bearing }));
}

function computeDistanceAndSpeed(pts: readonly GpsPoint[]) {
  let dist = 0;
  let maxSpd = 0;
  let sumSpd = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) dist += haversineMeters(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
    if (pts[i].speedMps > maxSpd) maxSpd = pts[i].speedMps;
    sumSpd += pts[i].speedMps;
  }
  return { distanceM: Math.round(dist), maxSpeedMps: maxSpd, avgSpeedMps: pts.length ? sumSpd / pts.length : 0 };
}

export function buildDayJourneysAndStops(
  allPoints: readonly GpsPoint[],
  day: string,
  captures: ReadonlyArray<number | { keyTs: number; endTs: number }>,
  anomalyTimestamps: ReadonlyArray<number | { ts: number; kind: AnomalyKind }>,
  resolvePlace: (lat: number, lon: number) => { label: string | null; kind: ArchiveStopDto['place_kind'] },
): { journeys: ArchiveJourneyDto[]; stops: ArchiveStopDto[] } {
  const sorted = [...allPoints].sort((a, b) => a.ts - b.ts);
  const sessions = splitOnTimeGaps(sorted);
  const captureSpans = captures.map((c) => (typeof c === 'number' ? { keyTs: c, endTs: c + 60 } : c));
  const anomEntries = anomalyTimestamps.map((a) =>
    typeof a === 'number' ? { ts: a, kind: null as AnomalyKind | null } : a,
  );
  const journeys: ArchiveJourneyDto[] = [];
  const stops: ArchiveStopDto[] = [];

  for (const session of sessions) {
    const sessStops = detectStops(session);
    for (const st of sessStops) {
      const place = resolvePlace(st.lat, st.lon);
      stops.push({
        start_ts: st.startTs,
        end_ts: st.endTs,
        lat: st.lat,
        lon: st.lon,
        duration_s: st.durationS,
        label: place.label,
        place_kind: place.kind,
      });
    }
    for (const [startTs, endTs] of buildSpans(session, sessStops)) {
      const pts = session.filter((p) => p.ts >= startTs && p.ts <= endTs);
      if (pts.length < 2) continue;
      const stats = computeDistanceAndSpeed(pts);
      if (stats.distanceM < MIN_JOURNEY_DISTANCE_M) continue;
      const startPlace = resolvePlace(pts[0].lat, pts[0].lon);
      const endPlace = resolvePlace(pts[pts.length - 1].lat, pts[pts.length - 1].lon);
      const sTs = pts[0].ts;
      const eTs = pts[pts.length - 1].ts;
      const matchedAnoms = anomEntries.filter((a) => a.ts >= sTs - 60 && a.ts <= eTs + 60);
      journeys.push({
        index: journeys.length,
        day,
        start_ts: sTs,
        end_ts: eTs,
        start_lat: pts[0].lat,
        start_lon: pts[0].lon,
        end_lat: pts[pts.length - 1].lat,
        end_lon: pts[pts.length - 1].lon,
        start_label: startPlace.label,
        end_label: endPlace.label,
        start_place_kind: startPlace.kind,
        end_place_kind: endPlace.kind,
        distance_m: stats.distanceM,
        duration_s: Math.max(1, eTs - sTs),
        max_speed_mps: Math.round(stats.maxSpeedMps * 100) / 100,
        avg_speed_mps: Math.round(stats.avgSpeedMps * 100) / 100,
        capture_keys: captureSpans.filter((c) => c.endTs >= sTs && c.keyTs <= eTs).map((c) => c.keyTs),
        anomaly_count: matchedAnoms.length,
        brake_count: matchedAnoms.filter((a) => a.kind === 'hard_brake').length,
        accel_count: matchedAnoms.filter((a) => a.kind === 'hard_accel').length,
        points: toTrackPoints(pts),
      });
    }
  }
  return { journeys, stops };
}
