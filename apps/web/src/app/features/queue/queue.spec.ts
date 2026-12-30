import { describe, expect, it } from 'vitest';
import type { QueueDaySummaryDto, QueueItemDto, QueueSummaryDto } from '@viofosync/shared';
import {
  QUEUE_TABS,
  buildItemBadges,
  buildRowActions,
  buildRowSubline,
  cameraChannelLabel,
  countForTab,
  dayCountForTab,
  dayKeyOfFilename,
  estimateBacklogEta,
  formatEta,
  formatSkipReason,
  selectionBytes,
  stateSeverity,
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

    expect(buildRowActions(baseItem).map((a) => a.id)).toEqual(['download-next', 'skip', 'preview']);
    expect(buildRowActions({ ...baseItem, state: 'failed' }).map((a) => a.id)).toEqual(['retry', 'skip', 'preview']);
    expect(buildRowActions({ ...baseItem, state: 'skipped' }).map((a) => a.id)).toEqual(['unskip']);
    expect(buildRowActions({ ...baseItem, state: 'done', locked: true }).map((a) => a.id)).toEqual(['lock', 'delete']);
    expect(buildRowActions({ ...baseItem, state: 'downloading' })).toEqual([]);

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
});
