import {
  anomalyDisplayMeta,
  type ArchiveCaptureGroupDto,
  type ArchiveClipSlotDto,
  type ArchiveJourneyDto,
  type CameraChannel,
  type ClipAnomalyDto,
  type PipPosition,
  type TimelineSegment,
} from '@viofosync/shared';
import { collageCellClass } from '../player/collage-snapshot';

const PIP_CORNER_CLASSES: Record<PipPosition, string> = {
  top_right: 'top-3 right-3',
  top_left: 'top-3 left-3',
  bottom_right: 'bottom-3 right-3',
  bottom_left: 'bottom-3 left-3',
};

export function orderSlotsForSegment(
  cap: ArchiveCaptureGroupDto | null,
  seg: TimelineSegment | null,
): ArchiveClipSlotDto[] {
  if (!cap) return [];
  const list = Object.values(cap.slots).filter((s): s is ArchiveClipSlotDto => Boolean(s));
  if (!seg) return list;
  const rank = (ch: CameraChannel) => (ch === seg.mainChannel ? 0 : ch === seg.pipChannel ? 1 : 2);
  return [...list].sort((a, b) => rank(a.channel) - rank(b.channel));
}

export function compositorCellClass(seg: TimelineSegment | null, index: number): string {
  const layout = seg?.layout ?? 'hero_split';
  if (layout === 'dual_pip' && index > 0) {
    const corner = PIP_CORNER_CLASSES[seg?.pipPosition ?? 'top_right'];
    const extra = index > 1 ? 'translate-y-4 opacity-90' : '';
    return `absolute ${corner} ${extra} aspect-video border border-white/50 rounded-md shadow-lg z-10`;
  }
  return collageCellClass(layout, index);
}

export function buildWaveformBuckets(
  samples: ReadonlyArray<{ ts: number; peak: number }>,
  segments: readonly TimelineSegment[],
  start: number,
  end: number,
  bucketCount = 120,
): Array<{ peak: number; muted: boolean }> {
  const span = Math.max(1, end - start);
  const buckets = new Array<number>(bucketCount).fill(0);
  for (const s of samples) {
    if (s.ts < start || s.ts > end) continue;
    const idx = Math.min(bucketCount - 1, Math.floor(((s.ts - start) / span) * bucketCount));
    if (s.peak > buckets[idx]) buckets[idx] = s.peak;
  }
  return buckets.map((peak, idx) => ({
    peak,
    muted: isTimestampMuted(segments, start + (idx / bucketCount) * span),
  }));
}

interface FilmstripTile {
  key: string;
  src: string;
  leftPct: number;
  widthPct: number;
}

interface TimelineTrackRow {
  channel: CameraChannel;
  tiles: FilmstripTile[];
}

export function pctOf(ts: number, startTs: number, endTs: number): number {
  const span = Math.max(1, endTs - startTs);
  return Math.max(0, Math.min(100, ((ts - startTs) / span) * 100));
}

export function sampleEvenly<T>(items: readonly T[], maxCount: number): T[] {
  if (maxCount <= 0 || items.length === 0) return [];
  if (items.length <= maxCount) return [...items];
  if (maxCount === 1) return [items[0]];
  const out: T[] = [];
  const lastIdx = items.length - 1;
  for (let i = 0; i < maxCount; i++) {
    out.push(items[Math.round((i * lastIdx) / (maxCount - 1))]);
  }
  return out;
}

export function buildFilmstripTracks(
  captures: readonly ArchiveCaptureGroupDto[],
  rangeStart: number,
  rangeEnd: number,
  maxTilesPerTrack = 16,
): TimelineTrackRow[] {
  const overlapping = sampleEvenly(
    captures.filter((c) => c.key_ts + c.duration_s >= rangeStart && c.key_ts <= rangeEnd),
    maxTilesPerTrack,
  );
  const channels = new Set<CameraChannel>();
  for (const c of overlapping) {
    for (const ch of c.channels) channels.add(ch);
  }
  const span = Math.max(1, rangeEnd - rangeStart);
  return [...channels].map((channel) => {
    const tiles: FilmstripTile[] = [];
    for (const c of overlapping) {
      const slot = c.slots[channel];
      if (!slot) continue;
      const leftPct = pctOf(c.key_ts, rangeStart, rangeEnd);
      const widthPct = Math.max(0.5, Math.min(100 - leftPct, (c.duration_s / span) * 100));
      tiles.push({
        key: `${channel}_${slot.id}`,
        src: `/api/archive/clip/${slot.id}/filmstrip.jpg`,
        leftPct,
        widthPct,
      });
    }
    return { channel, tiles };
  });
}

export function buildSpeedCurvePoints(
  journeys: readonly ArchiveJourneyDto[],
  rangeStart: number,
  rangeEnd: number,
): string {
  const rawPts = journeys
    .flatMap((j) => j.points)
    .filter((p) => p.ts >= rangeStart - 30 && p.ts <= rangeEnd + 30)
    .sort((a, b) => a.ts - b.ts);
  if (rawPts.length < 2) return '';
  const pts = sampleEvenly(rawPts, 250);
  const maxSpd = Math.max(15, ...pts.map((p) => p.speed_mps));
  return pts
    .map((p) => {
      const x = pctOf(p.ts, rangeStart, rangeEnd) * 10;
      const y = (1 - p.speed_mps / maxSpd) * 34 + 3;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

export function isTimestampMuted(segments: readonly TimelineSegment[], ts: number): boolean {
  const seg = segments.find((s) => ts >= s.startTs && ts < s.endTs);
  return Boolean(seg?.muted);
}

export function anomalyPinColor(a: ClipAnomalyDto): string {
  return anomalyDisplayMeta(a.kind).pinClass;
}

export function collectOverlappingWaveTargets(
  captures: readonly ArchiveCaptureGroupDto[],
  start: number,
  end: number,
  limit = 8,
): Array<{ keyTs: number; clipId: number }> {
  const overlapping = captures.filter((c) => c.key_ts + c.duration_s >= start && c.key_ts <= end);
  return sampleEvenly(overlapping, limit)
    .map((c) => ({
      keyTs: c.key_ts,
      clipId: c.slots.front?.id ?? Object.values(c.slots)[0]?.id ?? null,
    }))
    .filter((t): t is { keyTs: number; clipId: number } => t.clipId !== null);
}

export function clientXToTimestamp(
  clientX: number,
  container: HTMLElement,
  rangeStart: number,
  rangeEnd: number,
): number {
  const rect = container.getBoundingClientRect();
  const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  return Math.round(rangeStart + frac * (rangeEnd - rangeStart));
}

export function flattenWaveformResults(
  results: ReadonlyArray<PromiseSettledResult<Array<{ ts: number; peak: number }>>>,
): Array<{ ts: number; peak: number }> {
  const out: Array<{ ts: number; peak: number }> = [];
  for (const r of results) {
    if (r.status === 'fulfilled') out.push(...r.value);
  }
  return out;
}
