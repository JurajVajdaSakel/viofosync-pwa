import { describe, expect, it } from 'vitest';
import type { ArchiveCaptureGroupDto, ArchiveJourneyDto } from '@viofosync/shared';
import { resolveEditorShortcut, runEditorShortcut } from './editor-shortcuts';
import { createDefaultBlurBox, interpolateTelemetryAt, resolveCaptureAtTimestamp } from './editor-telemetry';
import { buildFilmstripTracks, buildSpeedCurvePoints } from './editor-timeline-helpers';

describe('resolveEditorShortcut', () => {
  it('maps editor keys and handles Shift+Arrow', () => {
    expect(resolveEditorShortcut({ key: ' ' })).toBe('toggle_play');
    expect(resolveEditorShortcut({ key: 'I' })).toBe('mark_in');
    expect(resolveEditorShortcut({ key: 'o' })).toBe('mark_out');
    expect(resolveEditorShortcut({ key: 's' })).toBe('split_segment');
    expect(resolveEditorShortcut({ key: 'c' })).toBe('cycle_main_camera');
    expect(resolveEditorShortcut({ key: 'p' })).toBe('cycle_layout');
    expect(resolveEditorShortcut({ key: 'm' })).toBe('toggle_mute');
    expect(resolveEditorShortcut({ key: 'b' })).toBe('add_blur_box');
    expect(resolveEditorShortcut({ key: 'ArrowLeft' })).toBe('step_back_1s');
    expect(resolveEditorShortcut({ key: 'ArrowRight', shiftKey: true })).toBe('step_fwd_5s');
    expect(resolveEditorShortcut({ key: ',' })).toBe('step_frame_back');
    expect(resolveEditorShortcut({ key: '.' })).toBe('step_frame_fwd');
    expect(resolveEditorShortcut({ key: '+' })).toBe('zoom_in');
    expect(resolveEditorShortcut({ key: '-' })).toBe('zoom_out');
    expect(resolveEditorShortcut({ key: '?' })).toBe('toggle_help');
  });

  it('ignores shortcuts inside editable controls or with modifier keys', () => {
    expect(resolveEditorShortcut({ key: ' ', target: { tagName: 'INPUT' } as EventTarget })).toBeNull();
    expect(resolveEditorShortcut({ key: 's', target: { tagName: 'TEXTAREA' } as EventTarget })).toBeNull();
    expect(resolveEditorShortcut({ key: 'c', target: { tagName: 'SELECT' } as EventTarget })).toBeNull();
    expect(
      resolveEditorShortcut({ key: 'b', target: { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget }),
    ).toBeNull();
    expect(resolveEditorShortcut({ key: 's', metaKey: true })).toBeNull();
    expect(resolveEditorShortcut({ key: 's', ctrlKey: true })).toBeNull();
  });

  it('maps J/K/L shuttle keys and dispatches them cleanly', () => {
    expect(resolveEditorShortcut({ key: 'j' })).toBe('shuttle_back');
    expect(resolveEditorShortcut({ key: 'K' })).toBe('shuttle_stop');
    expect(resolveEditorShortcut({ key: 'l' })).toBe('shuttle_fwd');

    const calls: string[] = [];
    const noop = () => {};
    const ctx = {
      togglePlay: noop,
      shuttleBack: () => calls.push('back'),
      shuttleStop: () => calls.push('stop'),
      shuttleForward: () => calls.push('fwd'),
      markIn: noop,
      markOut: noop,
      splitAtPlayhead: noop,
      cycleMainCamera: noop,
      cycleLayout: noop,
      toggleMute: noop,
      addBlurBox: noop,
      stepSeconds: noop,
      zoomBy: noop,
      toggleHelp: noop,
    };
    runEditorShortcut('shuttle_back', ctx);
    runEditorShortcut('shuttle_stop', ctx);
    runEditorShortcut('shuttle_fwd', ctx);
    expect(calls).toEqual(['back', 'stop', 'fwd']);
  });
});

describe('editor telemetry & capture lookup', () => {
  const captures: ArchiveCaptureGroupDto[] = [
    { key_ts: 1000, kind: 'normal', duration_s: 60, slots: {}, channels: ['front'], anomalies: [] },
    { key_ts: 1060, kind: 'normal', duration_s: 60, slots: {}, channels: ['front', 'rear'], anomalies: [] },
  ];

  const journeys: ArchiveJourneyDto[] = [
    {
      index: 0,
      day: '2026-03-15',
      start_ts: 1000,
      end_ts: 1060,
      start_lat: 43.65,
      start_lon: -79.38,
      end_lat: 43.66,
      end_lon: -79.37,
      start_label: 'Home',
      end_label: 'Work',
      start_place_kind: 'home',
      end_place_kind: 'named',
      distance_m: 1400,
      duration_s: 60,
      max_speed_mps: 20,
      avg_speed_mps: 10,
      capture_keys: [1000],
      anomaly_count: 0,
      points: [
        { ts: 1000, lat: 43.65, lon: -79.38, speed_mps: 10, bearing: 90 },
        { ts: 1020, lat: 43.66, lon: -79.37, speed_mps: 20, bearing: 90 },
      ],
    },
  ];

  it('resolves captures and nextCapture across boundaries', () => {
    const first = resolveCaptureAtTimestamp(captures, 1025);
    expect(first?.capture.key_ts).toBe(1000);
    expect(first?.offsetS).toBe(25);
    expect(first?.nextCapture?.key_ts).toBe(1060);

    const boundary = resolveCaptureAtTimestamp(captures, 1060);
    expect(boundary?.capture.key_ts).toBe(1060);
    expect(boundary?.offsetS).toBe(0);

    const second = resolveCaptureAtTimestamp(captures, 1085);
    expect(second?.capture.key_ts).toBe(1060);
    expect(second?.offsetS).toBe(25);
    expect(second?.nextCapture).toBeNull();
  });

  it('interpolates speed, coordinates, and SVG mini-trace', () => {
    const km = interpolateTelemetryAt(journeys, 1010, 'km');
    expect(km?.speedLabel).toBe('54 km/h');
    expect(km?.coordsLabel).toBe('43.65500, -79.37500');
    expect(km?.tracePointsSvg.split(' ').length).toBeGreaterThanOrEqual(2);

    const mi = interpolateTelemetryAt(journeys, 1010, 'miles');
    expect(mi?.speedLabel).toBe('34 mph');
  });

  it('clamps blur box endTs strictly greater than startTs when playhead is at outTs', () => {
    const box = createDefaultBlurBox('front', 1060, 1000, 1060);
    expect(box.startTs).toBe(1059);
    expect(box.endTs).toBe(1060);
    expect(box.endTs).toBeGreaterThan(box.startTs);
  });

  it('filters filmstrip tracks to captures overlapping [rangeStart, rangeEnd] and caps tiles', () => {
    const manyCaptures: ArchiveCaptureGroupDto[] = Array.from({ length: 10 }, (_, i) => {
      const ts = 1000 + i * 60;
      return {
        key_ts: ts,
        kind: 'normal',
        duration_s: 60,
        channels: ['front'],
        anomalies: [],
        slots: {
          front: {
            id: i + 1,
            channel: 'front',
            filename: `f_${i}.mp4`,
            size_bytes: 100,
            has_proxy: false,
            has_thumb: false,
            has_filmstrip: false,
            has_gpx: false,
          },
        },
      };
    });
    const tracks = buildFilmstripTracks(manyCaptures, 1120, 1300);
    expect(tracks).toHaveLength(1);
    expect(tracks[0].tiles.map((t) => t.key)).toEqual(['front_2', 'front_3', 'front_4', 'front_5', 'front_6']);

    const capped = buildFilmstripTracks(manyCaptures, 0, 5000, 3);
    expect(capped[0].tiles).toHaveLength(3);
    expect(capped[0].tiles.map((t) => t.key)).toEqual(['front_1', 'front_6', 'front_10']);
  });

  it('downsamples speed curve SVG vertices and runs binary search on large days and tracks', () => {
    const densePoints = Array.from({ length: 1000 }, (_, i) => ({
      ts: 1000 + i,
      lat: 43.65 + i * 0.0001,
      lon: -79.38 - i * 0.0001,
      speed_mps: 10 + (i % 15),
      bearing: 90,
    }));
    const bigJourney: ArchiveJourneyDto = {
      ...journeys[0],
      start_ts: 1000,
      end_ts: 1999,
      points: densePoints,
    };
    const svg = buildSpeedCurvePoints([bigJourney], 1000, 2000);
    const vertices = svg.split(' ').filter(Boolean);
    expect(vertices.length).toBeLessThanOrEqual(250);
    expect(vertices.length).toBeGreaterThan(200);

    const hudSnap = interpolateTelemetryAt([bigJourney], 1500, 'km');
    expect(hudSnap?.tracePointsSvg.split(' ').filter(Boolean).length).toBeLessThanOrEqual(40);
    expect(hudSnap?.speedLabel).toBe('54 km/h');

    const manyCaps: ArchiveCaptureGroupDto[] = Array.from({ length: 500 }, (_, i) => ({
      key_ts: 1000 + i * 60,
      kind: 'normal',
      duration_s: 60,
      channels: ['front'],
      anomalies: [],
      slots: {},
    }));
    expect(resolveCaptureAtTimestamp(manyCaps, 500)?.capture.key_ts).toBe(1000);
    expect(resolveCaptureAtTimestamp(manyCaps, 1000)?.capture.key_ts).toBe(1000);
    expect(resolveCaptureAtTimestamp(manyCaps, 1000 + 250 * 60 + 15)).toMatchObject({
      capture: { key_ts: 1000 + 250 * 60 },
      offsetS: 15,
    });
    expect(resolveCaptureAtTimestamp(manyCaps, 1000 + 250 * 60)?.capture.key_ts).toBe(1000 + 250 * 60);
    expect(resolveCaptureAtTimestamp(manyCaps, 99_999)?.capture.key_ts).toBe(1000 + 499 * 60);
  });
});
