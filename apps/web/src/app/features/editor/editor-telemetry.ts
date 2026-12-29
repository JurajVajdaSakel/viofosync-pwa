import type {
  ArchiveCaptureGroupDto,
  ArchiveDayDetailDto,
  ArchiveJourneyDto,
  JourneyTrackPointDto,
} from '@viofosync/shared';

interface TelemetryHudSnapshot {
  speedLabel: string;
  coordsLabel: string;
  timeLabel: string;
  tracePointsSvg: string;
}

interface CaptureLookupResult {
  capture: ArchiveCaptureGroupDto;
  offsetS: number;
  nextCapture: ArchiveCaptureGroupDto | null;
}

function buildMiniTraceSvg(points: readonly JourneyTrackPointDto[]): string {
  if (points.length < 2) return '';
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }
  const latSpan = Math.max(0.0001, maxLat - minLat);
  const lonSpan = Math.max(0.0001, maxLon - minLon);
  return points
    .map((p) => {
      const x = ((p.lon - minLon) / lonSpan) * 76 + 2;
      const y = (1 - (p.lat - minLat) / latSpan) * 36 + 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

function interpolatePair(a: JourneyTrackPointDto, b: JourneyTrackPointDto, ts: number) {
  const span = Math.max(0.001, b.ts - a.ts);
  const frac = Math.min(1, Math.max(0, (ts - a.ts) / span));
  return {
    lat: a.lat + (b.lat - a.lat) * frac,
    lon: a.lon + (b.lon - a.lon) * frac,
    speedMps: a.speed_mps + (b.speed_mps - a.speed_mps) * frac,
  };
}

function findPointAtTs(points: readonly JourneyTrackPointDto[], ts: number) {
  if (points.length === 0) return null;
  if (ts <= points[0].ts) return { lat: points[0].lat, lon: points[0].lon, speedMps: points[0].speed_mps };
  const last = points[points.length - 1];
  if (ts >= last.ts) return { lat: last.lat, lon: last.lon, speedMps: last.speed_mps };
  for (let i = 1; i < points.length; i++) {
    if (ts <= points[i].ts) return interpolatePair(points[i - 1], points[i], ts);
  }
  return { lat: last.lat, lon: last.lon, speedMps: last.speed_mps };
}

export function interpolateTelemetryAt(
  journeys: readonly ArchiveJourneyDto[],
  ts: number,
  units: 'km' | 'miles',
): TelemetryHudSnapshot | null {
  const journey =
    journeys.find((j) => ts >= j.start_ts - 10 && ts <= j.end_ts + 10) ?? journeys[0];
  if (!journey || journey.points.length === 0) return null;
  const sample = findPointAtTs(journey.points, ts);
  if (!sample) return null;
  const factor = units === 'miles' ? 2.236936 : 3.6;
  const unitLabel = units === 'miles' ? 'mph' : 'km/h';
  const traceSlice = journey.points.filter((p) => p.ts >= ts - 30 && p.ts <= ts + 30);
  const tracePoints = traceSlice.length >= 2 ? traceSlice : journey.points.slice(0, 60);
  return {
    speedLabel: `${Math.round(sample.speedMps * factor)} ${unitLabel}`,
    coordsLabel: `${sample.lat.toFixed(5)}, ${sample.lon.toFixed(5)}`,
    timeLabel: new Date(ts * 1000).toLocaleTimeString(),
    tracePointsSvg: buildMiniTraceSvg(tracePoints),
  };
}

export function resolveCaptureAtTimestamp(
  captures: readonly ArchiveCaptureGroupDto[],
  ts: number,
): CaptureLookupResult | null {
  if (captures.length === 0) return null;
  for (let i = 0; i < captures.length; i++) {
    const cap = captures[i];
    const endTs = cap.key_ts + cap.duration_s;
    const nextStart = captures[i + 1]?.key_ts;
    const withinUpper = nextStart !== undefined && nextStart <= endTs ? ts < nextStart : ts <= endTs;
    if (ts >= cap.key_ts && withinUpper) {
      return {
        capture: cap,
        offsetS: Math.max(0, ts - cap.key_ts),
        nextCapture: captures[i + 1] ?? null,
      };
    }
  }
  const fallbackIdx = ts < captures[0].key_ts ? 0 : captures.length - 1;
  const fallback = captures[fallbackIdx];
  return {
    capture: fallback,
    offsetS: Math.max(0, Math.min(fallback.duration_s, ts - fallback.key_ts)),
    nextCapture: captures[fallbackIdx + 1] ?? null,
  };
}

export function computeDayWindow(detail: ArchiveDayDetailDto, focusTs?: number): { start: number; end: number } {
  const caps = detail.captures;
  const minTs = caps[0].key_ts;
  const lastCap = caps[caps.length - 1];
  const maxTs = lastCap.key_ts + Math.max(10, lastCap.duration_s);
  if (detail.journeys.length === 0) {
    const anchor = focusTs ?? minTs;
    const winStart = Math.max(minTs, anchor - 300);
    return { start: winStart, end: Math.min(maxTs, Math.max(winStart + 60, anchor + 600)) };
  }
  const targetJ =
    (focusTs ? detail.journeys.find((j) => focusTs >= j.start_ts - 60 && focusTs <= j.end_ts + 60) : undefined) ??
    detail.journeys[0];
  const jCaps = caps.filter((c) => c.key_ts + c.duration_s >= targetJ.start_ts - 60 && c.key_ts <= targetJ.end_ts + 60);
  const firstCap = jCaps[0]?.key_ts ?? targetJ.start_ts;
  const lastCapEnd = jCaps.length > 0 ? jCaps[jCaps.length - 1].key_ts + jCaps[jCaps.length - 1].duration_s : targetJ.end_ts;
  const start = Math.max(minTs, Math.min(targetJ.start_ts, firstCap));
  return { start, end: Math.min(maxTs, Math.max(targetJ.end_ts, lastCapEnd, start + 10)) };
}

let blurSeq = 0;

export function createDefaultBlurBox(channel: string, playheadTs: number, inTs: number, outTs: number) {
  blurSeq += 1;
  const safeStart = Math.max(inTs, Math.min(outTs - 1, playheadTs));
  const safeEnd = Math.max(safeStart + 1, Math.min(outTs, safeStart + 8));
  return {
    id: `blur_${Date.now().toString(36)}_${blurSeq}`,
    channel,
    x: 0.35,
    y: 0.4,
    w: 0.25,
    h: 0.16,
    startTs: safeStart,
    endTs: safeEnd,
    strength: 18,
  };
}

export function cycleValue<T>(list: readonly T[], current: T): T {
  return list[(list.indexOf(current) + 1) % list.length];
}

export function clampRange(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function resolveInitialProjectRange(
  win: { start: number; end: number },
  focusTs?: number,
): { inTs: number; outTs: number; playheadTs: number } {
  const initIn = focusTs ? Math.max(win.start, focusTs - 15) : win.start;
  const initOut = focusTs ? Math.min(win.end, focusTs + 45) : Math.min(win.end, win.start + 60);
  return { inTs: initIn, outTs: Math.max(initIn + 2, initOut), playheadTs: focusTs ?? initIn };
}

export function resolveEditorInitTarget(
  projectIdParam: string | null,
  dayParam: string | null,
  tsParam: string | null,
  days: readonly string[],
): { mode: 'project'; id: number } | { mode: 'day'; day: string; focusTs?: number } | { mode: 'empty' } {
  const projId = Number(projectIdParam);
  if (Number.isInteger(projId) && projId > 0) return { mode: 'project', id: projId };
  const day = dayParam || days[0] || null;
  if (!day) return { mode: 'empty' };
  const ts = Number(tsParam);
  return { mode: 'day', day, focusTs: Number.isFinite(ts) && ts > 0 ? ts : undefined };
}
