import { describe, expect, it } from 'vitest';
import type { QueueDaySummaryDto, QueueItemDto, QueueSummaryDto } from '@viofosync/shared';
import {
  QUEUE_TABS,
  analyzeCameraDeleteSelection,
  buildItemBadges,
  buildRowActions,
  buildRowSubline,
  cameraChannelLabel,
  countForTab,
  dayCountForTab,
  dayKeyOfFilename,
  estimateBacklogEta,
  formatCameraDeleteResult,
  formatEta,
  formatSkipReason,
  selectCameraDeleteFilenames,
  selectionBytes,
  stateSeverity,
  stateTagLabel,
} from './queue-helpers';

describe('queue-helpers', () => {
  const summary: QueueSummaryDto = {
    total: 100,
    actionable: 12,
    downloading: 1,
    pending: 9,
    pending_bytes: 1024 * 1024 * 500,
    held: 3,
    failed: 2,
    skipped: 4,
    done: 70,
    done_today: 8,
    gone: 14,
    completed: 84,
    active_item: null,
  };

  const day: QueueDaySummaryDto = {
    day: '2026-12-30',
    total: 20,
    downloading: 1,
    pending: 5,
    held: 3,
    done: 8,
    failed: 2,
    skipped: 1,
    gone: 3,
    total_bytes: 5000,
    pending_bytes: 2000,
  };

  it('defines unified tabs and maps summary and day counts accurately', () => {
    expect(QUEUE_TABS.map((t) => t.id)).toEqual([
      'actionable',
      'pending',
      'failed',
      'skipped',
      'completed',
      'all',
    ]);
    expect(countForTab(null, 'actionable')).toBe(0);
    expect(countForTab(summary, 'actionable')).toBe(12);
    expect(countForTab(summary, 'downloading')).toBe(1);
    expect(countForTab(summary, 'pending')).toBe(9);
    expect(countForTab(summary, 'failed')).toBe(2);
    expect(countForTab(summary, 'skipped')).toBe(4);
    expect(countForTab(summary, 'completed')).toBe(84);
    expect(countForTab(summary, 'all')).toBe(100);

    expect(dayCountForTab(day, 'actionable')).toBe(8);
    expect(dayCountForTab(day, 'actionable', true)).toBe(3);
    expect(dayCountForTab(day, 'downloading')).toBe(1);
    expect(dayCountForTab(day, 'pending')).toBe(5);
    expect(dayCountForTab(day, 'pending', true)).toBe(3);
    expect(dayCountForTab(day, 'failed')).toBe(2);
    expect(dayCountForTab(day, 'skipped')).toBe(1);
    expect(dayCountForTab(day, 'completed')).toBe(11);
    expect(dayCountForTab(day, 'all')).toBe(20);
  });

  it('formats ETAs and estimates backlog duration', () => {
    expect(formatEta(null)).toBe('');
    expect(formatEta(-5)).toBe('');
    expect(formatEta(Number.NaN)).toBe('');
    expect(formatEta(42)).toBe('42s');
    expect(formatEta(120)).toBe('2m');
    expect(formatEta(145)).toBe('2m 25s');
    expect(formatEta(3600)).toBe('1h');
    expect(formatEta(3900)).toBe('1h 5m');

    expect(estimateBacklogEta(0, 1000)).toBeNull();
    expect(estimateBacklogEta(1000, 0)).toBeNull();
    expect(estimateBacklogEta(1000, null)).toBeNull();
    expect(estimateBacklogEta(3600, 10)).toBe('6m');
  });

  it('maps camera channels, day keys, severities, skip reasons, and selection bytes', () => {
    expect(cameraChannelLabel('F')).toBe('Front');
    expect(cameraChannelLabel('PR')).toBe('Rear');
    expect(cameraChannelLabel('EI')).toBe('Interior');
    expect(cameraChannelLabel('T')).toBe('Tele');
    expect(cameraChannelLabel('X')).toBeNull();
    expect(cameraChannelLabel(null)).toBeNull();

    expect(dayKeyOfFilename('2026_1230_155021_001399F.MP4')).toBe('2026-12-30');
    expect(dayKeyOfFilename('invalid.mp4')).toBeNull();
    expect(dayKeyOfFilename(null)).toBeNull();

    expect(stateSeverity('done')).toBe('success');
    expect(stateSeverity('downloading')).toBe('info');
    expect(stateSeverity('failed')).toBe('danger');
    expect(stateSeverity('skipped')).toBe('secondary');
    expect(stateSeverity('gone')).toBe('secondary');
    expect(stateSeverity('pending')).toBe('warn');

    expect(formatSkipReason('geofence')).toBe('Skipped by geofence');
    expect(formatSkipReason('user')).toBe('Skipped by user');
    expect(formatSkipReason('manual')).toBe('Skipped (manual)');
    expect(formatSkipReason(null)).toBe('Skipped');

    const baseItem: QueueItemDto = {
      id: 1,
      filename: 'a.MP4',
      source_dir: '/DCIM/Movie/a.MP4',
      remote_size: 1000,
      recorded_at: 1,
      camera: 'F',
      event_type: 'normal',
      state: 'pending',
      priority: 0,
      attempts: 0,
      last_error: null,
      enqueued_at: 1,
      manual: false,
      requested_at: null,
      skip_reason: null,
      locked: false,
      remote_complete: null,
      is_ro: false,
    };
    const items: QueueItemDto[] = [
      baseItem,
      { ...baseItem, id: 2, filename: 'b.MP4', remote_size: 2500 },
      { ...baseItem, id: 3, filename: 'c.MP4', remote_size: null },
    ];
    expect(selectionBytes(items, new Set(['a.MP4', 'c.MP4']))).toBe(1000);
    expect(selectionBytes(items, new Set(['a.MP4', 'b.MP4']))).toBe(3500);
  });

  it('builds item badges, row actions, and sublines', () => {
    const baseItem: QueueItemDto = {
      id: 1,
      filename: '2026_1230_155021_001399F.MP4',
      source_dir: '/DCIM/Movie/RO/2026_1230_155021_001399F.MP4',
      remote_size: 1000,
      recorded_at: 1,
      camera: 'F',
      event_type: 'parking',
      state: 'pending',
      priority: 10,
      attempts: 0,
      last_error: null,
      enqueued_at: 1,
      manual: false,
      requested_at: 100,
      skip_reason: null,
      locked: false,
      remote_complete: null,
      is_ro: true,
      held: true,
      stranded: true,
    };

    expect(buildItemBadges(null)).toEqual([]);
    expect(buildItemBadges(baseItem).map((b) => b.label)).toEqual(['Front', 'RO', 'P', 'Stranded', 'Next']);
    expect(buildItemBadges(baseItem, false).map((b) => b.label)).toEqual(['Front', 'RO', 'P', 'Stranded']);

    expect(buildRowActions(baseItem).map((a) => a.id)).toEqual(['download-next', 'skip', 'preview', 'delete']);
    expect(buildRowActions({ ...baseItem, state: 'failed' }).map((a) => a.id)).toEqual(['retry', 'skip', 'preview', 'delete']);
    expect(buildRowActions({ ...baseItem, state: 'skipped' }).map((a) => a.id)).toEqual(['unskip', 'delete']);
    expect(buildRowActions({ ...baseItem, state: 'done', locked: true }).map((a) => a.id)).toEqual(['lock', 'delete']);
    expect(buildRowActions({ ...baseItem, state: 'downloading' }).map((a) => a.id)).toEqual(['skip', 'delete']);
    expect(buildRowActions({ ...baseItem, state: 'gone' })).toEqual([]);
    expect(buildRowActions({ ...baseItem, state: 'done', manual: true }).map((a) => a.id)).toEqual(['lock']);

    expect(stateTagLabel({ ...baseItem, state: 'done' })).toBe('downloaded');
    expect(stateTagLabel({ ...baseItem, state: 'gone', skip_reason: null })).toBe('synced');
    expect(stateTagLabel({ ...baseItem, state: 'gone', skip_reason: 'deleted_unverified' })).toBe('deleted');
    expect(stateTagLabel({ ...baseItem, state: 'pending' })).toBe('pending');

    expect(buildRowSubline({ ...baseItem, state: 'gone', skip_reason: 'deleted_unverified' }, 'order', null)).toEqual({
      text: 'Deleted from camera (not downloaded)',
      danger: false,
      tooltip: null,
    });
    expect(buildRowSubline({ ...baseItem, state: 'gone', skip_reason: null }, 'order', null)).toEqual({
      text: 'Downloaded & removed from camera',
      danger: false,
      tooltip: null,
    });

    expect(buildRowSubline({ ...baseItem, state: 'failed', attempts: 3, last_error: 'Timeout' }, 'order', null)).toEqual({
      text: 'Attempt 3 · Timeout',
      danger: true,
      tooltip: 'Timeout',
    });
    expect(buildRowSubline({ ...baseItem, state: 'skipped', skip_reason: 'geofence' }, 'order', null)).toEqual({
      text: 'Skipped by geofence',
      danger: false,
      tooltip: null,
    });
    expect(buildRowSubline({ ...baseItem, held: false }, 'order', 2)).toEqual({
      text: '#2 up next',
      danger: false,
      tooltip: null,
    });
    expect(buildRowSubline({ ...baseItem, held: false }, 'order', 25)).toEqual({
      text: 'Queued',
      danger: false,
      tooltip: null,
    });
    expect(buildRowSubline({ ...baseItem, held: false }, 'largest', 1)).toBeNull();
  });

  it('analyzes mixed camera delete selections and formats grouped refusal results', () => {
    const base: QueueItemDto = {
      id: 1,
      filename: 'a.MP4',
      source_dir: '/DCIM/Movie/a.MP4',
      remote_size: 100,
      recorded_at: 1,
      camera: 'F',
      event_type: 'normal',
      state: 'pending',
      priority: 0,
      attempts: 0,
      last_error: null,
      enqueued_at: 1,
      manual: false,
      requested_at: null,
      skip_reason: null,
      locked: false,
      remote_complete: null,
      is_ro: false,
    };

    const mixed: QueueItemDto[] = [
      { ...base, id: 1, filename: 'dl.MP4', state: 'downloading', remote_size: 500 },
      { ...base, id: 2, filename: 'ro.MP4', state: 'pending', is_ro: true, locked: true, remote_size: 200 },
      { ...base, id: 3, filename: 'ok.MP4', state: 'done', remote_size: 300 },
      { ...base, id: 4, filename: 'gone.MP4', state: 'gone', remote_size: 400 },
      { ...base, id: 5, filename: 'imp.MP4', state: 'done', manual: true, remote_size: 600 },
      { ...base, id: 6, filename: 'ok-ro.MP4', state: 'done', is_ro: true, remote_size: 100 },
    ];
    const plan = analyzeCameraDeleteSelection(mixed.slice(0, 5));
    expect(plan).toEqual({
      total: 5,
      verified: 1,
      undownloaded: 2,
      downloading: 1,
      activeDownloadingFilename: 'dl.MP4',
      ro: 1,
      locked: 1,
      protectedCount: 1,
      unprotectedVerifiedCount: 1,
      unprotectedUndownloadedCount: 1,
      alreadyGone: 1,
      manual: 1,
      deletableCount: 3,
      deletableBytes: 1000,
      deletableFilenames: ['dl.MP4', 'ro.MP4', 'ok.MP4'],
    });

    expect(selectCameraDeleteFilenames(mixed, { allowUnverified: false, includeProtected: false })).toEqual(['ok.MP4']);
    expect(selectCameraDeleteFilenames(mixed, { allowUnverified: false, includeProtected: true })).toEqual(['ok.MP4', 'ok-ro.MP4']);
    expect(selectCameraDeleteFilenames(mixed, { allowUnverified: true, includeProtected: false })).toEqual(['dl.MP4', 'ok.MP4']);
    expect(selectCameraDeleteFilenames(mixed, { allowUnverified: true, includeProtected: true })).toEqual(['dl.MP4', 'ro.MP4', 'ok.MP4', 'ok-ro.MP4']);

    expect(
      formatCameraDeleteResult({
        ok: true,
        deleted: 2,
        deleted_verified: 0,
        deleted_unverified: 2,
        aborted_active: true,
        refused: [],
      }),
    ).toEqual({
      severity: 'success',
      text: 'Deleted 2 undownloaded clip(s) from camera (stopped active download).',
    });

    expect(
      formatCameraDeleteResult({
        ok: true,
        deleted: 0,
        deleted_verified: 0,
        deleted_unverified: 0,
        aborted_active: false,
        refused: [
          { filename: 'a.MP4', code: 'not_downloaded', reason: 'not downloaded locally yet' },
          { filename: 'b.MP4', code: 'not_downloaded', reason: 'not downloaded locally yet' },
          { filename: 'c.MP4', code: 'ro_protected', reason: 'RO event clip is protected' },
        ],
      }),
    ).toEqual({
      severity: 'warn',
      text: 'Deleted 0 from camera; refused 3: 2 not downloaded locally, 1 RO event protected.',
    });

    expect(
      formatCameraDeleteResult({
        ok: true,
        deleted: 1,
        deleted_verified: 1,
        deleted_unverified: 0,
        aborted_active: false,
        refused: [{ filename: 'z.MP4', code: 'camera_unreachable', reason: 'camera unreachable' }],
      }),
    ).toEqual({
      severity: 'warn',
      text: 'Deleted 1 verified clip(s) from camera; refused 1: 1 camera unreachable.',
    });
  });
});
