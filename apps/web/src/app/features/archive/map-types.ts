import type { ArchiveCaptureGroupDto, ArchiveJourneyDto } from '@viofosync/shared';

export type {
  ArchiveJourneyDto,
  ArchiveStopDto,
  ClipAnomalyDto as ArchiveAnomaly,
} from '@viofosync/shared';

export function resolveJourneyStartCaptureKey(
  j: ArchiveJourneyDto,
  caps: readonly ArchiveCaptureGroupDto[],
): number | null {
  if (caps.length === 0) return null;
  const available = new Set(caps.map((c) => c.key_ts));
  const listed = j.capture_keys.find((k) => available.has(k));
  if (listed !== undefined) return listed;

  const overlapping = caps.find((c) => c.key_ts + c.duration_s >= j.start_ts && c.key_ts <= j.end_ts);
  if (overlapping) return overlapping.key_ts;

  let nearest = caps[0];
  let best = Math.abs(nearest.key_ts - j.start_ts);
  for (const c of caps) {
    const d = Math.abs(c.key_ts - j.start_ts);
    if (d < best) {
      best = d;
      nearest = c;
    }
  }
  return nearest.key_ts;
}
