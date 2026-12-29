import type { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import type { ArchiveCaptureGroupDto, ArchiveJourneyDto, CameraVehicleDto } from '@viofosync/shared';

export type {
  ArchiveJourneyDto,
  ArchiveStopDto,
  ClipAnomalyDto as ArchiveAnomaly,
} from '@viofosync/shared';

export function findActiveAndNextCapture(
  caps: readonly ArchiveCaptureGroupDto[],
  activeKeyTs: number | null,
): { active: ArchiveCaptureGroupDto | null; next: ArchiveCaptureGroupDto | null } {
  if (caps.length === 0) return { active: null, next: null };
  const idx = caps.findIndex((c) => c.key_ts === activeKeyTs);
  const activeIdx = idx >= 0 ? idx : 0;
  return {
    active: caps[activeIdx],
    next: activeIdx + 1 < caps.length ? caps[activeIdx + 1] : null,
  };
}

export function applySeekTimestamp(
  caps: readonly ArchiveCaptureGroupDto[],
  ts: number,
  setActiveKey: (keyTs: number) => void,
  setCurrentTs: (ts: number) => void,
): void {
  const cap = caps.find((c) => ts >= c.key_ts && ts <= c.key_ts + c.duration_s);
  if (cap) setActiveKey(cap.key_ts);
  setCurrentTs(ts);
}

export async function fetchCameraVehicles(http: HttpClient): Promise<CameraVehicleDto[]> {
  try {
    const res = await firstValueFrom(http.get<{ cameras: CameraVehicleDto[] }>('/api/cameras'));
    return res.cameras;
  } catch {
    return [];
  }
}

export function filterCapturesForJourney(
  j: Pick<ArchiveJourneyDto, 'capture_keys' | 'start_ts' | 'end_ts'>,
  caps: readonly ArchiveCaptureGroupDto[],
): ArchiveCaptureGroupDto[] {
  if (j.capture_keys.length > 0) {
    const keys = new Set(j.capture_keys);
    const matched = caps.filter((c) => keys.has(c.key_ts));
    if (matched.length > 0) return matched;
  }
  return caps.filter((c) => c.key_ts + c.duration_s >= j.start_ts && c.key_ts <= j.end_ts);
}

export function resolveJourneyStartCaptureKey(
  j: Pick<ArchiveJourneyDto, 'capture_keys' | 'start_ts' | 'end_ts'>,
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
