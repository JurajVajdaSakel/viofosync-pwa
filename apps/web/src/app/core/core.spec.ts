import { describe, expect, it } from 'vitest';
import type { ArchiveCaptureGroupDto, ArchiveJourneyDto } from '@viofosync/shared';
import { filterCapturesForJourney, resolveJourneyStartCaptureKey } from '../features/archive/map-types';
import { WsProgressService } from './ws-progress.service';
import { formatBytes, formatClockHm } from './format';

describe('WsProgressService surgical signal updates', () => {
  it('updates keyed itemProgress and exportProgress maps without dropping sibling entries', () => {
    const svc = new WsProgressService();
    svc.applyEvent({
      type: 'item_progress',
      data: { filename: 'A.MP4', bytes_done: 50, total_bytes: 100, speed_bps: 10, eta_s: 5 },
    });
    svc.applyEvent({
      type: 'item_progress',
      data: { filename: 'B.MP4', bytes_done: 20, total_bytes: 100, speed_bps: 10, eta_s: 8 },
    });
    svc.applyEvent({
      type: 'export_progress',
      data: { job_id: 7, progress: 0.42, state: 'running' },
    });
    svc.applyEvent({
      type: 'queue_changed',
      data: { pending_count: 3, pending_bytes: 4096 },
    });

    expect(svc.itemProgress()['A.MP4'].bytes_done).toBe(50);
    expect(svc.itemProgress()['B.MP4'].bytes_done).toBe(20);
    expect(svc.exportProgress()[7].progress).toBe(0.42);
    expect(svc.syncStatus().pending_count).toBe(3);
    expect(svc.queueVersion()).toBe(1);
    svc.disconnect();
  });
});

describe('format utilities', () => {
  it('formats byte sizes cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1024 * 1024 * 25)).toBe('25 MB');
    expect(formatClockHm(null)).toBe('—');
  });
});

describe('resolveJourneyStartCaptureKey', () => {
  const makeCap = (key_ts: number, duration_s = 60): ArchiveCaptureGroupDto => ({
    key_ts,
    kind: 'normal',
    duration_s,
    slots: {},
    channels: ['front'],
    anomalies: [],
  });
  const makeJourney = (index: number, start_ts: number, end_ts: number, capture_keys: number[]): ArchiveJourneyDto => ({
    index,
    day: '2026-12-27',
    start_ts,
    end_ts,
    start_lat: 43.65,
    start_lon: -79.38,
    end_lat: 43.66,
    end_lon: -79.37,
    start_label: 'A',
    end_label: 'B',
    start_place_kind: null,
    end_place_kind: null,
    distance_m: 1000,
    duration_s: end_ts - start_ts,
    max_speed_mps: 15,
    avg_speed_mps: 10,
    capture_keys,
    anomaly_count: 0,
    points: [],
  });

  it('picks each journey own capture_keys and falls back to overlapping/nearest rather than caps[0]', () => {
    const caps = [makeCap(1000, 60), makeCap(1060, 60), makeCap(5000, 60), makeCap(5060, 60)];
    const j1 = makeJourney(0, 1000, 1120, [1000, 1060]);
    const j2 = makeJourney(1, 5000, 5120, [5000, 5060]);
    expect(resolveJourneyStartCaptureKey(j1, caps)).toBe(1000);
    expect(resolveJourneyStartCaptureKey(j2, caps)).toBe(5000);

    // Fallback with empty capture_keys still selects the overlapping capture, not caps[0]
    const j2NoKeys = makeJourney(1, 5010, 5120, []);
    expect(resolveJourneyStartCaptureKey(j2NoKeys, caps)).toBe(5000);

    // Fallback when shifted outside all clip intervals selects nearest capture
    const jLate = makeJourney(2, 5200, 5300, []);
    expect(resolveJourneyStartCaptureKey(jLate, caps)).toBe(5060);
    expect(resolveJourneyStartCaptureKey(j1, [])).toBeNull();

    // filterCapturesForJourney strictly returns the selected journey's captures
    expect(filterCapturesForJourney(j1, caps).map((c) => c.key_ts)).toEqual([1000, 1060]);
    expect(filterCapturesForJourney(j2, caps).map((c) => c.key_ts)).toEqual([5000, 5060]);
    expect(filterCapturesForJourney(j2NoKeys, caps).map((c) => c.key_ts)).toEqual([5000, 5060]);
  });
});
