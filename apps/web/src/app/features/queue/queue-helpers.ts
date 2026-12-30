import {
  CHANNEL_LABELS,
  channelOf,
  parseViofoFilename,
  type QueueDaySummaryDto,
  type QueueItemDto,
  type QueueSortMode,
  type QueueStateFilter,
  type QueueSummaryDto,
} from '@viofosync/shared';
import type { VsSeverity } from '../../shared/ui/vs-button.component';
import type { VsIconName } from '../../shared/ui/vs-icon.component';

export interface QueueTabSpec {
  readonly id: QueueStateFilter;
  readonly label: string;
}

export interface QueueBadge {
  readonly label: string;
  readonly severity: VsSeverity;
}

export type QueueRowActionId = 'download-next' | 'retry' | 'skip' | 'unskip' | 'preview' | 'lock' | 'delete';

export interface QueueRowAction {
  readonly id: QueueRowActionId;
  readonly icon: VsIconName;
  readonly label: string;
  readonly tooltip: string;
  readonly tone: 'default' | 'accent' | 'warn' | 'danger';
}

export interface QueueRowSubline {
  readonly text: string;
  readonly danger: boolean;
  readonly tooltip: string | null;
}

export const QUEUE_TABS: readonly QueueTabSpec[] = [
  { id: 'actionable', label: 'Active Queue' },
  { id: 'pending', label: 'Pending' },
  { id: 'failed', label: 'Failed' },
  { id: 'skipped', label: 'Skipped' },
  { id: 'completed', label: 'Completed' },
  { id: 'all', label: 'All' },
];

export function countForTab(summary: QueueSummaryDto | null, tab: QueueStateFilter): number {
  if (!summary) return 0;
  switch (tab) {
    case 'actionable':
      return summary.actionable;
    case 'downloading':
      return summary.downloading;
    case 'pending':
      return summary.pending;
    case 'failed':
      return summary.failed;
    case 'skipped':
      return summary.skipped;
    case 'completed':
      return summary.completed;
    case 'all':
      return summary.total;
  }
}

export function dayCountForTab(
  day: QueueDaySummaryDto,
  tab: QueueStateFilter,
  heldOnly = false,
): number {
  if (heldOnly) return day.held;
  switch (tab) {
    case 'actionable':
      return day.downloading + day.failed + day.pending;
    case 'downloading':
      return day.downloading;
    case 'pending':
      return day.pending;
    case 'failed':
      return day.failed;
    case 'skipped':
      return day.skipped;
    case 'completed':
      return day.done + day.gone;
    case 'all':
      return day.total;
  }
}

export function formatEta(etaS: number | null | undefined): string {
  if (etaS === null || etaS === undefined || !Number.isFinite(etaS) || etaS < 0) return '';
  const totalSec = Math.round(etaS);
  if (totalSec >= 3600) {
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.round((totalSec % 3600) / 60);
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  if (totalSec >= 60) {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  return `${totalSec}s`;
}

export function estimateBacklogEta(
  pendingBytes: number,
  speedBps: number | null | undefined,
): string | null {
  if (!Number.isFinite(pendingBytes) || pendingBytes <= 0) return null;
  if (speedBps === null || speedBps === undefined || !Number.isFinite(speedBps) || speedBps <= 0) {
    return null;
  }
  const formatted = formatEta(pendingBytes / speedBps);
  return formatted || null;
}

export function cameraChannelLabel(camera: string | null | undefined): string | null {
  const ch = channelOf(camera);
  if (ch === 'other') return null;
  return CHANNEL_LABELS[ch];
}

export function dayKeyOfFilename(filename: string | null | undefined): string | null {
  if (!filename) return null;
  return parseViofoFilename(filename)?.dayKey ?? null;
}

export function stateSeverity(state: string): VsSeverity {
  switch (state) {
    case 'done':
      return 'success';
    case 'downloading':
      return 'info';
    case 'failed':
      return 'danger';
    case 'skipped':
    case 'gone':
      return 'secondary';
    default:
      return 'warn';
  }
}

export function formatSkipReason(reason: string | null | undefined): string {
  switch (reason) {
    case 'geofence':
      return 'Skipped by geofence';
    case 'user':
      return 'Skipped by user';
    default:
      return reason ? `Skipped (${reason})` : 'Skipped';
  }
}

export function selectionBytes(items: readonly QueueItemDto[], selected: ReadonlySet<string>): number {
  let total = 0;
  for (const item of items) {
    if (selected.has(item.filename)) {
      total += item.remote_size ?? 0;
    }
  }
  return total;
}

export function mergeUniqueQueueItems(batches: readonly (readonly QueueItemDto[])[]): QueueItemDto[] {
  const seen = new Set<number>();
  const merged: QueueItemDto[] = [];
  for (const batch of batches) {
    for (const item of batch) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

export function buildItemBadges(item: QueueItemDto | null, includePriority = true): QueueBadge[] {
  if (!item) return [];
  const badges: QueueBadge[] = [];
  const ch = cameraChannelLabel(item.camera ?? item.filename);
  if (ch) badges.push({ label: ch, severity: 'secondary' });
  if (item.is_ro) badges.push({ label: 'RO', severity: 'danger' });
  if (item.event_type === 'parking') badges.push({ label: 'P', severity: 'info' });
  if (item.held) badges.push({ label: item.stranded ? 'Stranded' : 'Held', severity: 'warn' });
  if (includePriority && item.state === 'pending' && (item.requested_at || item.priority > 0)) {
    badges.push({ label: item.requested_at ? 'Next' : 'Boosted', severity: 'primary' });
  }
  return badges;
}

function skipAction(filename: string): QueueRowAction {
  return {
    id: 'skip',
    icon: 'close',
    label: `Skip ${filename}`,
    tooltip: 'Skip downloading this clip',
    tone: 'default',
  };
}

function previewAction(filename: string): QueueRowAction {
  return {
    id: 'preview',
    icon: 'eye',
    label: `Preview ${filename}`,
    tooltip: 'Fetch remote thumbnail preview from camera (cmd=4001)',
    tone: 'default',
  };
}

export function buildRowActions(item: QueueItemDto): QueueRowAction[] {
  const f = item.filename;
  if (item.state === 'pending') {
    return [
      { id: 'download-next', icon: 'arrow-up', label: `Download ${f} next`, tooltip: 'Download this clip next', tone: 'accent' },
      skipAction(f),
      previewAction(f),
    ];
  }
  if (item.state === 'failed') {
    return [
      { id: 'retry', icon: 'refresh', label: `Retry ${f}`, tooltip: 'Retry this failed download', tone: 'danger' },
      skipAction(f),
      previewAction(f),
    ];
  }
  if (item.state === 'skipped') {
    return [
      { id: 'unskip', icon: 'play', label: `Unskip ${f}`, tooltip: 'Re-enable this skipped clip', tone: 'accent' },
    ];
  }
  if (item.state === 'done') {
    return [
      {
        id: 'lock',
        icon: 'lock',
        label: `${item.locked ? 'Unlock' : 'Lock'} ${f}`,
        tooltip: item.locked ? 'Unlock clip' : 'Lock against retention eviction',
        tone: item.locked ? 'warn' : 'default',
      },
      { id: 'delete', icon: 'trash', label: `Delete ${f} from camera`, tooltip: 'Delete verified clip from camera SD card', tone: 'danger' },
    ];
  }
  return [];
}

export function buildRowSubline(
  item: QueueItemDto,
  sortMode: QueueSortMode,
  pendingRank: number | null,
): QueueRowSubline | null {
  if (item.state === 'failed') {
    const err = item.last_error?.trim() ?? '';
    return {
      text: `Attempt ${item.attempts}${err ? ' · ' + err : ''}`,
      danger: true,
      tooltip: err || 'Download failed',
    };
  }
  if (item.state === 'skipped') {
    return { text: formatSkipReason(item.skip_reason), danger: false, tooltip: null };
  }
  if (item.state === 'pending' && sortMode === 'order' && !item.held && pendingRank !== null) {
    return { text: pendingRank <= 20 ? `#${pendingRank} up next` : 'Queued', danger: false, tooltip: null };
  }
  return null;
}
