import { describe, expect, it } from 'vitest';
import type { DashboardIncidentItemDto, StorageUsageDto } from '@viofosync/shared';
import {
  exportStateSeverity,
  formatDistance,
  formatDurationShort,
  formatRelativeTime,
  formatSpeed,
  incidentBadge,
  storageSeverity,
} from './dashboard-helpers';

describe('dashboard-helpers', () => {
  it('formats distance and speed in km and miles', () => {
    expect(formatDistance(0, 'km')).toBe('0.0 km');
    expect(formatDistance(14250, 'km')).toBe('14.3 km');
    expect(formatDistance(16093.44, 'miles')).toBe('10.0 mi');

    expect(formatSpeed(null, 'km')).toBe('—');
    expect(formatSpeed(25, 'km')).toBe('90 km/h');
    expect(formatSpeed(26.8224, 'miles')).toBe('60 mph');
  });

  it('formats durations and relative times', () => {
    expect(formatDurationShort(0)).toBe('0m');
    expect(formatDurationShort(45)).toBe('1m');
    expect(formatDurationShort(3600)).toBe('1h');
    expect(formatDurationShort(4500)).toBe('1h 15m');

    const now = 1_700_000_000;
    expect(formatRelativeTime(null, now)).toBe('—');
    expect(formatRelativeTime(now - 10, now)).toBe('just now');
    expect(formatRelativeTime(now - 240, now)).toBe('4m ago');
    expect(formatRelativeTime(now + 180, now)).toBe('in 3m');
    expect(formatRelativeTime(now - 7200, now)).toBe('2h ago');
    expect(formatRelativeTime(now - 172800, now)).toBe('2d ago');
  });

  it('maps incidents, storage usage, and export states to severities', () => {
    const base: DashboardIncidentItemDto = {
      clip_id: 1,
      day: '2026-12-29',
      ts: 1000,
      kind: 'hard_brake',
      is_ro: true,
      locked: true,
      peak_g: -0.62,
      speed_mps: 15,
      basename: 'clip.MP4',
      place_label: null,
    };
    expect(incidentBadge(base)).toEqual({ label: 'Hard Brake -0.62g', severity: 'danger' });
    expect(incidentBadge({ ...base, kind: 'impact_e', peak_g: 2.1 })).toEqual({ label: 'Impact 2.10g', severity: 'danger' });
    expect(incidentBadge({ ...base, kind: 'sharp_turn', peak_g: 0.55 })).toEqual({ label: 'Sharp Turn 0.55g', severity: 'warn' });
    expect(incidentBadge({ ...base, kind: 'hard_accel', peak_g: 0.45 })).toEqual({ label: 'Hard Accel 0.45g', severity: 'warn' });
    expect(incidentBadge({ ...base, kind: 'ro', peak_g: null })).toEqual({ label: 'Locked RO', severity: 'danger' });
    expect(incidentBadge({ ...base, kind: 'locked', peak_g: null })).toEqual({ label: 'Protected', severity: 'info' });

    const stor = (used_pct: number | null, threshold_pct: number | null = 80): StorageUsageDto => ({
      mode: 'quota',
      used_bytes: 0,
      total_bytes: 100,
      used_pct,
      threshold_pct,
      max_days: 30,
    });
    expect(storageSeverity(stor(null))).toBe('secondary');
    expect(storageSeverity(stor(50, 80))).toBe('primary');
    expect(storageSeverity(stor(72, 80))).toBe('warn');
    expect(storageSeverity(stor(82, 80))).toBe('danger');

    expect(exportStateSeverity('done')).toBe('success');
    expect(exportStateSeverity('running')).toBe('info');
    expect(exportStateSeverity('queued')).toBe('warn');
    expect(exportStateSeverity('paused')).toBe('warn');
    expect(exportStateSeverity('failed')).toBe('danger');
    expect(exportStateSeverity('cancelled')).toBe('secondary');
  });
});
