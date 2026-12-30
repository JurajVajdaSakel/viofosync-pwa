import type {
  DashboardDto,
  DashboardIncidentItemDto,
  DistanceUnits,
  ExportJobState,
  JourneyListItemDto,
  StorageUsageDto,
  SyncErrorPayload,
  SyncStatusPayload,
} from '@viofosync/shared';
import type { VsSeverity } from '../../shared/ui/vs-button.component';

export function formatDistance(meters: number, units: DistanceUnits): string {
  if (!Number.isFinite(meters) || meters <= 0) return units === 'miles' ? '0.0 mi' : '0.0 km';
  if (units === 'miles') {
    return `${(meters / 1609.344).toFixed(1)} mi`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatSpeed(mps: number | null | undefined, units: DistanceUnits): string {
  if (mps === null || mps === undefined || !Number.isFinite(mps) || mps < 0) return '—';
  if (units === 'miles') {
    return `${Math.round(mps * 2.236936)} mph`;
  }
  return `${Math.round(mps * 3.6)} km/h`;
}

export function formatDurationShort(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0m';
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem === 0 ? `${hrs}h` : `${hrs}h ${rem}m`;
}

export function formatRelativeTime(
  epochSec: number | null | undefined,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  if (!epochSec || !Number.isFinite(epochSec)) return '—';
  const diff = Math.round(epochSec - nowSec);
  const abs = Math.abs(diff);
  if (abs < 45) return 'just now';
  let value: string;
  if (abs < 3600) {
    value = `${Math.round(abs / 60)}m`;
  } else if (abs < 86400) {
    value = `${Math.round(abs / 3600)}h`;
  } else {
    value = `${Math.round(abs / 86400)}d`;
  }
  return diff >= 0 ? `in ${value}` : `${value} ago`;
}

export function incidentBadge(item: DashboardIncidentItemDto): { label: string; severity: VsSeverity } {
  const gSuffix =
    item.peak_g !== null && Number.isFinite(item.peak_g) ? ` ${item.peak_g.toFixed(2)}g` : '';
  switch (item.kind) {
    case 'hard_brake':
      return { label: `Hard Brake${gSuffix}`, severity: 'danger' };
    case 'impact_e':
      return { label: `Impact${gSuffix}`, severity: 'danger' };
    case 'sharp_turn':
      return { label: `Sharp Turn${gSuffix}`, severity: 'warn' };
    case 'hard_accel':
      return { label: `Hard Accel${gSuffix}`, severity: 'warn' };
    case 'ro':
      return { label: 'Locked RO', severity: 'danger' };
    case 'locked':
      return { label: 'Protected', severity: 'info' };
  }
}

export function storageSeverity(storage: StorageUsageDto): VsSeverity {
  const pct = storage.used_pct;
  if (pct === null || !Number.isFinite(pct)) return 'secondary';
  const threshold = storage.threshold_pct ?? 0;
  const dangerAt = threshold > 0 ? threshold : 90;
  const warnAt = (threshold > 0 ? threshold : 85) - 10;
  if (pct >= dangerAt) return 'danger';
  if (pct >= warnAt) return 'warn';
  return 'primary';
}

export function exportStateSeverity(state: ExportJobState): VsSeverity {
  switch (state) {
    case 'done':
      return 'success';
    case 'running':
      return 'info';
    case 'queued':
    case 'paused':
      return 'warn';
    case 'failed':
      return 'danger';
    case 'cancelled':
      return 'secondary';
  }
}

export function formatEtaShort(etaS: number | null): string {
  if (etaS === null || !Number.isFinite(etaS) || etaS < 0) return 'ETA —';
  if (etaS < 60) return `ETA ${Math.round(etaS)}s`;
  return `ETA ${Math.floor(etaS / 60)}m ${Math.round(etaS % 60)}s`;
}

export function syncBadgeState(sync: SyncStatusPayload): { label: string; severity: VsSeverity } {
  if (sync.error) return { label: sync.running ? sync.phase || 'Syncing' : 'Error', severity: 'danger' };
  if (sync.running) return { label: sync.phase || 'Syncing', severity: 'info' };
  if (sync.dashcam_online === true) return { label: 'Online', severity: 'success' };
  if (sync.dashcam_online === false) return { label: 'Offline', severity: 'warn' };
  return { label: 'Idle', severity: 'secondary' };
}

export function isStorageOverThreshold(storage: StorageUsageDto | undefined): boolean {
  if (!storage || storage.used_pct === null) return false;
  const limit = storage.threshold_pct && storage.threshold_pct > 0 ? storage.threshold_pct : 85;
  return storage.used_pct >= limit;
}

export function buildAttentionItems(
  syncErr: SyncErrorPayload | null,
  data: DashboardDto | null,
): string[] {
  const items: string[] = [];
  if (syncErr) items.push(`Sync error: ${syncErr.message}`);
  const failed = data?.queue.failed_count ?? 0;
  if (failed > 0) items.push(`${failed} failed download${failed === 1 ? '' : 's'}`);
  if (isStorageOverThreshold(data?.storage) && data?.storage.used_pct !== null && data?.storage.used_pct !== undefined) {
    items.push(`Storage at ${data.storage.used_pct.toFixed(1)}%`);
  }
  return items;
}

export function applyResolvedJourneyLabels(
  cur: DashboardDto,
  items: JourneyListItemDto[],
): DashboardDto {
  let latestMap = cur.latest_journey_map;
  if (latestMap) {
    const match = items.find(
      (j) => j.day === latestMap!.day && j.index === latestMap!.journey.index,
    );
    if (match) {
      latestMap = {
        ...latestMap,
        journey: {
          ...latestMap.journey,
          start_label: match.start_label ?? latestMap.journey.start_label,
          end_label: match.end_label ?? latestMap.journey.end_label,
          start_place_kind: match.start_place_kind ?? latestMap.journey.start_place_kind,
          end_place_kind: match.end_place_kind ?? latestMap.journey.end_place_kind,
        },
      };
    }
  }
  return { ...cur, recent_journeys: items, latest_journey_map: latestMap };
}
