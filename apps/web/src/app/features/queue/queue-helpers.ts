import {
  CHANNEL_LABELS,
  channelOf,
  parseViofoFilename,
  type QueueDaySummaryDto,
  type QueueDeleteCameraRefusalCode,
  type QueueDeleteCameraResultDto,
  type QueueItemDto,
  type QueueSortMode,
  type QueueStateFilter,
  type QueueSummaryDto,
} from '@viofosync/shared';
import type { VsSeverity } from '../../shared/ui/vs-button.component';
import type { VsIconName } from '../../shared/ui/vs-icon.component';
import type { VsMessageSeverity } from '../../shared/ui/vs-message.component';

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

export interface QueueCameraDeletePlan {
  readonly total: number;
  readonly verified: number;
  readonly undownloaded: number;
  readonly downloading: number;
  readonly activeDownloadingFilename: string | null;
  readonly ro: number;
  readonly locked: number;
  readonly protectedCount: number;
  readonly unprotectedVerifiedCount: number;
  readonly unprotectedUndownloadedCount: number;
  readonly alreadyGone: number;
  readonly manual: number;
  readonly deletableCount: number;
  readonly deletableBytes: number;
  readonly deletableFilenames: string[];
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

export function stateTagLabel(item: QueueItemDto): string {
  if (item.state === 'done') return 'downloaded';
  if (item.state === 'gone') {
    return item.skip_reason === 'deleted_unverified' ? 'deleted' : 'synced';
  }
  return item.state;
}

interface MutableDeletePlan {
  verified: number;
  undownloaded: number;
  downloading: number;
  activeDownloadingFilename: string | null;
  ro: number;
  locked: number;
  protectedCount: number;
  unprotectedVerifiedCount: number;
  unprotectedUndownloadedCount: number;
  alreadyGone: number;
  manual: number;
  deletableBytes: number;
  deletableFilenames: string[];
}

function recordDeletableItem(acc: MutableDeletePlan, item: QueueItemDto): void {
  acc.deletableFilenames.push(item.filename);
  acc.deletableBytes += item.remote_size ?? 0;
  const isProtected = item.is_ro || item.locked;
  acc.ro += Number(item.is_ro);
  acc.locked += Number(item.locked);
  acc.protectedCount += Number(isProtected);

  if (item.state === 'done') {
    acc.verified += 1;
    acc.unprotectedVerifiedCount += Number(!isProtected);
    return;
  }
  acc.undownloaded += 1;
  acc.unprotectedUndownloadedCount += Number(!isProtected);
  if (item.state === 'downloading') {
    acc.downloading += 1;
    acc.activeDownloadingFilename ??= item.filename;
  }
}

export function analyzeCameraDeleteSelection(items: readonly QueueItemDto[]): QueueCameraDeletePlan {
  const acc: MutableDeletePlan = {
    verified: 0,
    undownloaded: 0,
    downloading: 0,
    activeDownloadingFilename: null,
    ro: 0,
    locked: 0,
    protectedCount: 0,
    unprotectedVerifiedCount: 0,
    unprotectedUndownloadedCount: 0,
    alreadyGone: 0,
    manual: 0,
    deletableBytes: 0,
    deletableFilenames: [],
  };

  for (const item of items) {
    if (item.state === 'gone') acc.alreadyGone += 1;
    else if (item.manual) acc.manual += 1;
    else recordDeletableItem(acc, item);
  }

  return {
    total: items.length,
    ...acc,
    deletableCount: acc.deletableFilenames.length,
  };
}

export function selectCameraDeleteFilenames(
  items: readonly QueueItemDto[],
  opts: { allowUnverified: boolean; includeProtected: boolean },
): string[] {
  return items
    .filter((item) => {
      if (item.state === 'gone' || item.manual) return false;
      if (!opts.includeProtected && (item.is_ro || item.locked)) return false;
      if (!opts.allowUnverified && item.state !== 'done') return false;
      return true;
    })
    .map((item) => item.filename);
}

const REFUSAL_LABELS: Record<QueueDeleteCameraRefusalCode, string> = {
  not_downloaded: 'not downloaded locally',
  ro_protected: 'RO event protected',
  locked: 'locked',
  size_mismatch: 'local/camera size mismatch',
  already_gone: 'already deleted from camera',
  no_camera: 'no camera configured',
  camera_unreachable: 'camera unreachable',
  camera_refused: 'camera refused delete',
  error: 'failed',
};

const HARD_REFUSAL_CODES: ReadonlySet<QueueDeleteCameraRefusalCode> = new Set([
  'camera_unreachable',
  'camera_refused',
  'error',
  'size_mismatch',
]);

function formatDeletedSummary(res: QueueDeleteCameraResultDto): string {
  if (res.deleted <= 0) return 'Deleted 0 from camera';
  const suffix = res.aborted_active ? ' (stopped active download)' : '';
  if (res.deleted_verified > 0 && res.deleted_unverified > 0) {
    return `Deleted ${res.deleted} from camera (${res.deleted_verified} verified, ${res.deleted_unverified} without local copy)${suffix}`;
  }
  const kind = res.deleted_unverified > 0 ? 'undownloaded' : 'verified';
  return `Deleted ${res.deleted} ${kind} clip(s) from camera${suffix}`;
}

function formatRefusedBreakdown(refused: QueueDeleteCameraResultDto['refused']): string {
  const counts = new Map<QueueDeleteCameraRefusalCode, number>();
  for (const r of refused) {
    counts.set(r.code, (counts.get(r.code) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([code, count]) => `${count} ${REFUSAL_LABELS[code]}`)
    .join(', ');
}

export function formatCameraDeleteResult(
  res: QueueDeleteCameraResultDto,
): { severity: VsMessageSeverity; text: string } {
  const deletedPart = formatDeletedSummary(res);
  if (res.refused.length === 0) {
    return { severity: res.deleted > 0 ? 'success' : 'info', text: `${deletedPart}.` };
  }
  const hasHardError = res.refused.some((r) => HARD_REFUSAL_CODES.has(r.code));
  const severity: VsMessageSeverity = res.deleted > 0 ? 'warn' : hasHardError ? 'error' : 'warn';
  return {
    severity,
    text: `${deletedPart}; refused ${res.refused.length}: ${formatRefusedBreakdown(res.refused)}.`,
  };
}

function skipAction(filename: string, tooltip = 'Skip downloading this clip'): QueueRowAction {
  return {
    id: 'skip',
    icon: 'close',
    label: `Skip ${filename}`,
    tooltip,
    tone: 'default',
  };
}

function deleteAction(item: QueueItemDto): QueueRowAction | null {
  if (item.state === 'gone' || item.manual) return null;
  const f = item.filename;
  if (item.state === 'done') {
    return {
      id: 'delete',
      icon: 'trash',
      label: `Delete ${f} from camera`,
      tooltip: 'Delete from camera SD card (local copy verified)',
      tone: 'danger',
    };
  }
  if (item.state === 'downloading') {
    return {
      id: 'delete',
      icon: 'trash',
      label: `Stop and delete ${f} from camera`,
      tooltip: 'Stop download and permanently delete from camera SD card',
      tone: 'danger',
    };
  }
  return {
    id: 'delete',
    icon: 'trash',
    label: `Delete ${f} from camera`,
    tooltip: 'Permanently delete from camera SD card without downloading',
    tone: 'danger',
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

function baseRowActions(item: QueueItemDto): QueueRowAction[] {
  const f = item.filename;
  switch (item.state) {
    case 'pending':
      return [
        { id: 'download-next', icon: 'arrow-up', label: `Download ${f} next`, tooltip: 'Download this clip next', tone: 'accent' },
        skipAction(f),
        previewAction(f),
      ];
    case 'downloading':
      return [skipAction(f, 'Stop and skip this download')];
    case 'failed':
      return [
        { id: 'retry', icon: 'refresh', label: `Retry ${f}`, tooltip: 'Retry this failed download', tone: 'danger' },
        skipAction(f),
        previewAction(f),
      ];
    case 'skipped':
      return [{ id: 'unskip', icon: 'play', label: `Unskip ${f}`, tooltip: 'Re-enable this skipped clip', tone: 'accent' }];
    case 'done':
      return [{
        id: 'lock',
        icon: 'lock',
        label: `${item.locked ? 'Unlock' : 'Lock'} ${f}`,
        tooltip: item.locked ? 'Unlock clip' : 'Lock against retention eviction',
        tone: item.locked ? 'warn' : 'default',
      }];
    default:
      return [];
  }
}

export function buildRowActions(item: QueueItemDto): QueueRowAction[] {
  const actions = baseRowActions(item);
  const del = deleteAction(item);
  if (del) actions.push(del);
  return actions;
}

export function buildRowSubline(
  item: QueueItemDto,
  sortMode: QueueSortMode,
  pendingRank: number | null,
): QueueRowSubline | null {
  if (item.state === 'gone') {
    return {
      text: item.skip_reason === 'deleted_unverified'
        ? 'Deleted from camera (not downloaded)'
        : 'Downloaded & removed from camera',
      danger: false,
      tooltip: null,
    };
  }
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
