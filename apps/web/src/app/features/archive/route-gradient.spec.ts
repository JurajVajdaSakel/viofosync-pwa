import { describe, expect, it } from 'vitest';
import type { ArchiveJourneyDto } from '@viofosync/shared';
import { buildJourneyGradientRoute, speedColorExpression } from './route-gradient';

function makeJourney(points: ArchiveJourneyDto['points'], index = 0, avgSpeedMps = 15): ArchiveJourneyDto {
  const first = points[0];
  const last = points[points.length - 1];
  return {
    index,
    day: '2026-12-31',
    start_ts: first ? first.ts : 0,
    end_ts: last ? last.ts : 0,
    start_lat: first ? first.lat : 0,
    start_lon: first ? first.lon : 0,
    end_lat: last ? last.lat : 0,
    end_lon: last ? last.lon : 0,
    start_label: null,
    end_label: null,
    start_place_kind: null,
    end_place_kind: null,
    distance_m: 1000,
    duration_s: points.length,
    max_speed_mps: 30,
    avg_speed_mps: avgSpeedMps,
    capture_keys: [],
    anomaly_count: 0,
    points,
  };
}

describe('buildJourneyGradientRoute', () => {
  it('returns null for fewer than 2 points or stationary duplicate coordinates', () => {
    expect(buildJourneyGradientRoute(makeJourney([]))).toBeNull();
    expect(
      buildJourneyGradientRoute(makeJourney([{ ts: 1, lat: 43.7, lon: -79.4, speed_mps: 0, bearing: 0 }])),
    ).toBeNull();
    expect(
      buildJourneyGradientRoute(
        makeJourney([
          { ts: 1, lat: 43.7, lon: -79.4, speed_mps: 0, bearing: 0 },
          { ts: 2, lat: 43.7, lon: -79.4, speed_mps: 5, bearing: 0 },
        ]),
      ),
    ).toBeNull();
  });

  it('deduplicates stationary points and emits exact ramp colors at 0, 8, 18, and >=28 m/s', () => {
    const j = makeJourney([
      { ts: 0, lat: 43.7, lon: -79.4, speed_mps: 0, bearing: 90 },
      { ts: 1, lat: 43.7, lon: -79.4, speed_mps: 0, bearing: 90 },
      { ts: 2, lat: 43.7, lon: -79.39, speed_mps: 8, bearing: 90 },
      { ts: 3, lat: 43.7, lon: -79.38, speed_mps: 18, bearing: 90 },
      { ts: 4, lat: 43.7, lon: -79.37, speed_mps: 35, bearing: 90 },
    ]);

    const result = buildJourneyGradientRoute(j);
    expect(result).not.toBeNull();
    expect(result!.feature.geometry.coordinates).toHaveLength(4);

    const expr = result!.gradientExpression;
    expect(expr.slice(0, 3)).toEqual(['interpolate', ['linear'], ['line-progress']]);

    const stops: Array<[number, string]> = [];
    for (let i = 3; i < expr.length; i += 2) {
      stops.push([expr[i] as number, expr[i + 1] as string]);
    }
    expect(stops[0]).toEqual([0, '#38bdf8']);
    expect(stops[stops.length - 1]).toEqual([1, '#ef4444']);
    expect(stops.map((s) => s[1])).toEqual(['#38bdf8', '#22c55e', '#eab308', '#ef4444']);
    for (let i = 1; i < stops.length; i++) {
      expect(stops[i][0]).toBeGreaterThan(stops[i - 1][0]);
    }
  });

  it('caps a 3,600-point oscillating journey at <=256 strictly ascending stops', () => {
    const points: ArchiveJourneyDto['points'] = [];
    for (let i = 0; i < 3600; i++) {
      const speed = 14 + 14 * Math.sin(i / 18);
      points.push({
        ts: i,
        lat: 43.7 + i * 0.00001,
        lon: -79.4 + i * 0.0001,
        speed_mps: speed,
        bearing: 90,
      });
    }

    const result = buildJourneyGradientRoute(makeJourney(points), 256);
    expect(result).not.toBeNull();
    const expr = result!.gradientExpression;
    expect(expr.slice(0, 3)).toEqual(['interpolate', ['linear'], ['line-progress']]);
    expect(expr.length).toBeLessThanOrEqual(3 + 256 * 2);
    expect(expr.length).toBeGreaterThan(7);

    let prev = -1;
    for (let i = 3; i < expr.length; i += 2) {
      const p = expr[i] as number;
      expect(p).toBeGreaterThan(prev);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
      prev = p;
    }
    expect(expr[3]).toBe(0);
    expect(expr[expr.length - 2]).toBe(1);
  });

  it('builds the matching MapLibre data-driven speed color expression for fallback mode', () => {
    expect(speedColorExpression('speed_mps')).toEqual([
      'interpolate',
      ['linear'],
      ['get', 'speed_mps'],
      0, '#38bdf8',
      8, '#22c55e',
      18, '#eab308',
      28, '#ef4444',
    ]);
  });
});
