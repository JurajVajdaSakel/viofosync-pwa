import { describe, expect, it } from 'vitest';
import {
  CAMERAS,
  DESTRUCTIVE_CMDS,
  EXPORT_JOB_TYPES,
  MASKED_SECRET,
  PAIR_TOLERANCE_S,
  SaveEditorProjectSchema,
  SettingsSchema,
  anomalyDisplayMeta,
  buildContinuousRouteGeoJson,
  buildSpeedRouteGeoJson,
  clampTrimBounds,
  estimateNominalSdCapacityBytes,
  formatAnomalyTooltip,
  journeyAnomalyBadges,
  summarizeCaptureAnomalies,
  type ArchiveJourneyDto,
  type ClipAnomalyDto,
  commandSupportStatus,
  computeDriftCorrection,
  createDefaultProjectAst,
  detectModel,
  exportDownloadName,
  findActiveBlurBoxesAt,
  findActiveSegmentAt,
  groupCaptures,
  groupingSubdir,
  isDestructiveCmd,
  isRoSource,
  mergeSegmentWithPrevious,
  migrateLegacyProfileKeys,
  moveSegmentBoundary,
  normalizeLocations,
  parseClipIds,
  parseViofoFilename,
  resolveSensorTag,
  splitSegmentAt,
  updateSegmentPatch,
  validateNewPassword,
  validatePartialSettings,
} from '../src/index.js';

describe('cameras & export naming', () => {
  it('exposes F/R/T/I registry with F as GPS lens and symmetrical 3CH PiP job types', () => {
    expect(CAMERAS.map((c) => c.letter)).toEqual(['F', 'R', 'T', 'I']);
    expect(CAMERAS.find((c) => c.gps)?.letter).toBe('F');
    expect(EXPORT_JOB_TYPES).toContain('pip_front_tele');
    expect(EXPORT_JOB_TYPES).toContain('pip_front_interior');
    expect(EXPORT_JOB_TYPES).toContain('join_tele');
    expect(EXPORT_JOB_TYPES).toContain('pip_interior');
  });

  it('formats export download names and parses clip ids', () => {
    const t1 = Math.floor(new Date(2026, 2, 15, 14, 30, 0).getTime() / 1000);
    const t2 = Math.floor(new Date(2026, 2, 15, 15, 2, 0).getTime() / 1000);
    expect(exportDownloadName('join_front', [{ timestamp: t1 }, { timestamp: t2 }], 42)).toBe(
      '2026-03-15_1430-1502_front_2clips.mp4',
    );
    expect(exportDownloadName('pip_front_tele', [], 7, 'My Car')).toBe('My_Car_export_7.mp4');
    expect(parseClipIds('[1,2,3]')).toEqual([1, 2, 3]);
    expect(parseClipIds('{"clip_ids":[4,5],"encoder":"qsv"}')).toEqual([4, 5]);
    expect(parseClipIds('bad json')).toEqual([]);
  });

  it('detects RO source paths for both POSIX and Windows separators', () => {
    expect(isRoSource('/DCIM/Movie/RO/2026_0315_143000_0001F.MP4')).toBe(true);
    expect(isRoSource('A:\\DCIM\\Movie\\RO\\2026_0315_143000_0001F.MP4')).toBe(true);
    expect(isRoSource('/DCIM/Movie/Parking/2026_0315_143000_0001PF.MP4')).toBe(false);
  });
});

describe('filename parsing & capture pairing', () => {
  it('parses all 4 Viofo filename layouts', () => {
    const standard = parseViofoFilename('2026_0315_143022_000123ET.MP4');
    expect(standard).toMatchObject({
      dayKey: '2026-03-15',
      captureKey: '20260315143022',
      sequence: 123,
      camera: 'ET',
      lensLetter: 'T',
      channel: 'tele',
      eventType: 'event',
      isGpsLens: false,
      isCompact: false,
    });

    const noYearSep = parseViofoFilename('20260315_143022_0045PF.MP4');
    expect(noYearSep).toMatchObject({
      dayKey: '2026-03-15',
      camera: 'PF',
      channel: 'front',
      eventType: 'parking',
      isGpsLens: true,
    });

    const seqLess = parseViofoFilename('2026_0315_143022_R.MP4');
    expect(seqLess).toMatchObject({
      dayKey: '2026-03-15',
      sequence: 0,
      camera: 'R',
      channel: 'rear',
      eventType: 'normal',
    });

    const compact = parseViofoFilename('20260315143022_000012.MP4');
    expect(compact).toMatchObject({
      dayKey: '2026-03-15',
      sequence: 12,
      camera: 'F',
      channel: 'front',
      isGpsLens: true,
      isCompact: true,
    });

    expect(parseViofoFilename('not-a-clip.mp4')).toBeNull();
  });

  it('groups clips within PAIR_TOLERANCE_S without overwriting filled slots', () => {
    expect(PAIR_TOLERANCE_S).toBe(3);
    const items = [
      { ts: 100, kind: 'normal', slot: 'front', id: 'f1' },
      { ts: 102, kind: 'normal', slot: 'rear', id: 'r1' },
      { ts: 101, kind: 'normal', slot: 'tele', id: 't1' },
      { ts: 102, kind: 'normal', slot: 'front', id: 'f2' },
    ];
    const groups = groupCaptures(items, {
      timestamp: (i) => i.ts,
      kind: (i) => i.kind,
      slot: (i) => i.slot,
    });
    expect(groups).toHaveLength(2);
    expect(Object.keys(groups[0].slots).sort()).toEqual(['front', 'rear', 'tele']);
    expect(groups[1].slots.front.id).toBe('f2');
  });

  it('computes archive grouping subdirs', () => {
    const ts = Math.floor(new Date(2026, 2, 15, 12, 0, 0).getTime() / 1000);
    expect(groupingSubdir(ts, 'daily')).toBe('2026-03-15');
    expect(groupingSubdir(ts, 'daily', true)).toBe('2026-03-15/RO');
    expect(groupingSubdir(ts, 'monthly')).toBe('2026-03');
    expect(groupingSubdir(ts, 'yearly')).toBe('2026');
    expect(groupingSubdir(ts, 'none', true)).toBe('RO');
  });
});

describe('novatek safety, model detection & sensors', () => {
  it('protects all 9 DESTRUCTIVE_CMDS', () => {
    for (const id of [3010, 3011, 3013, 3018, 3023, 4003, 8230, 9316, 9317]) {
      expect(DESTRUCTIVE_CMDS[id]).toBeTruthy();
      expect(isDestructiveCmd(id)).toBe(true);
    }
    expect(isDestructiveCmd(3012)).toBe(false);
  });

  it('prefers longest model match (A329S over A329) and parses TelephotoSensor', () => {
    expect(detectModel('VIOFO_A329S_V1.2_260101')).toBe('A329S');
    expect(resolveSensorTag({ FrontSensor: '1', RearSensor: '1', TelephotoSensor: '1' })).toBe('F+R+T');
    expect(resolveSensorTag({ FrontSensor: '1', RearSensor: '1', InteriorSensor: '1', TeleSensor: '1' })).toBe('F+R+I+T');
    expect(commandSupportStatus(9322, 'F+R+T').supported).toBe(false);
    expect(commandSupportStatus(9322, 'F+R+I').supported).toBe(true);
  });
});

describe('settings schema & migrations', () => {
  it('enforces MQTT_HOST when enabled and DISK_CRITICAL_PCT >= RETENTION_DISK_PCT', () => {
    expect(() => SettingsSchema.parse({ MQTT_ENABLED: true, MQTT_HOST: '' })).toThrow();
    expect(() => SettingsSchema.parse({ RETENTION_DISK_PCT: 90, DISK_CRITICAL_PCT: 80 })).toThrow();
    const ok = SettingsSchema.parse({
      LOCATIONS: [
        { name: 'Office', lat: 43.65, lon: -79.38, radius_m: 50, is_home: false },
        { name: 'Home', lat: 43.7, lon: -79.4, radius_m: 30, is_home: false },
      ],
    });
    expect(ok.LOCATIONS.filter((l) => l.is_home)).toHaveLength(1);
    expect(ok.LOCATIONS[0].is_home).toBe(true);
  });

  it('normalizes multiple homes and folds legacy profile keys', () => {
    const homes = normalizeLocations([
      { name: 'A', lat: 1, lon: 2, is_home: true },
      { name: 'B', lat: 3, lon: 4, is_home: true },
    ]);
    expect(homes.map((h) => h.is_home)).toEqual([true, false]);

    const migrated = migrateLegacyProfileKeys({ SYNC_RO_ONLY: true, GPS_TRIAGE: '1' });
    expect(migrated.changed).toBe(true);
    expect(migrated.data).toMatchObject({
      PRIMARY_SCOPE: 'ro_only',
      ALTERNATIVE_SCOPE: 'ro_only',
      PRIMARY_GPS_TRIAGE: true,
      ALTERNATIVE_GPS_TRIAGE: true,
    });
  });

  it('rejects secret mutation via PUT and skips MASKED_SECRET sentinel', () => {
    expect(() => validatePartialSettings({ WEB_PASSWORD: 'secret' })).toThrow();
    expect(validatePartialSettings({ MQTT_PASSWORD: MASKED_SECRET, THEME: 'light' })).toEqual({ THEME: 'light' });
    expect(SettingsSchema.parse({}).AUTO_POWER_OFF_AFTER_SYNC).toBe(false);
    expect(validatePartialSettings({ AUTO_POWER_OFF_AFTER_SYNC: true })).toEqual({ AUTO_POWER_OFF_AFTER_SYNC: true });
    expect(() => validateNewPassword('short')).toThrow();
    expect(() => validateNewPassword('valid-password-123')).not.toThrow();
  });
});

describe('multicam drift correction', () => {
  it('applies deadband, micro-rate steering, and hard seek snap thresholds', () => {
    expect(computeDriftCorrection(10.0, 10.015)).toMatchObject({ action: 'none', rate: 1 });
    const slowDown = computeDriftCorrection(10.0, 10.08, 1);
    expect(slowDown.action).toBe('rate');
    expect(slowDown.rate).toBeGreaterThanOrEqual(0.92);
    expect(slowDown.rate).toBeLessThan(1);

    const speedUp = computeDriftCorrection(10.0, 9.93, 1);
    expect(speedUp.action).toBe('rate');
    expect(speedUp.rate).toBeLessThanOrEqual(1.08);
    expect(speedUp.rate).toBeGreaterThan(1);

    const startupSkew = computeDriftCorrection(10.0, 10.25, 1);
    expect(startupSkew.action).toBe('rate');
    expect(startupSkew.rate).toBeGreaterThanOrEqual(0.92);
    expect(startupSkew.rate).toBeLessThan(1);

    const snap = computeDriftCorrection(12.5, 13.0, 1);
    expect(snap).toMatchObject({ action: 'seek', targetTime: 12.5, rate: 1 });
  });
});

describe('editor AST operations & Zod validation', () => {
  it('splits, moves boundaries, patches, merges, clamps trim bounds, and validates schemas', () => {
    const ast = createDefaultProjectAst(100, 160, 'front', 'rear');
    expect(ast.segments).toHaveLength(1);

    const split = splitSegmentAt(ast.segments, 125);
    expect(split).toHaveLength(2);
    expect(split[0].endTs).toBe(125);
    expect(split[1].startTs).toBe(125);

    const moved = moveSegmentBoundary(split, 0, 135);
    expect(moved[0].endTs).toBe(135);
    expect(moved[1].startTs).toBe(135);

    const clampedBoundary = moveSegmentBoundary(moved, 0, 100);
    expect(clampedBoundary[0].endTs).toBe(101);

    const patched = updateSegmentPatch(moved, moved[1].id, {
      layout: 'dual_pip',
      muted: true,
      pipScale: 0.32,
      pipOpacity: 0.8,
    });
    expect(findActiveSegmentAt(patched, 140)).toMatchObject({ layout: 'dual_pip', muted: true, pipScale: 0.32 });

    const trimmed = clampTrimBounds(90, 200, 110, 150, patched);
    expect(trimmed.inTs).toBe(110);
    expect(trimmed.outTs).toBe(150);
    expect(trimmed.segments[0].startTs).toBe(110);
    expect(trimmed.segments[trimmed.segments.length - 1].endTs).toBe(150);

    const merged = mergeSegmentWithPrevious(trimmed.segments, trimmed.segments[1].id);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ startTs: 110, endTs: 150 });

    const boxes = [
      { id: 'b1', channel: 'front', x: 0.2, y: 0.3, w: 0.1, h: 0.1, startTs: 115, endTs: 130, strength: 16 },
    ];
    expect(findActiveBlurBoxesAt(boxes, 120, 'front')).toHaveLength(1);
    expect(findActiveBlurBoxesAt(boxes, 120, 'rear')).toHaveLength(0);
    expect(findActiveBlurBoxesAt(boxes, 140, 'front')).toHaveLength(0);

    const valid = SaveEditorProjectSchema.parse({
      title: 'Highway near miss',
      date: '2026-03-15',
      in_ts: 110,
      out_ts: 150,
      project: { ...ast, segments: merged, blurBoxes: boxes },
    });
    expect(valid.title).toBe('Highway near miss');
    expect(() =>
      SaveEditorProjectSchema.parse({
        title: 'Bad',
        in_ts: 150,
        out_ts: 110,
        project: ast,
      }),
    ).toThrow();
  });
});

describe('route GeoJSON builders', () => {
  const makeJourney = (
    index: number,
    points: ArchiveJourneyDto['points'],
    avgSpeedMps = 15,
  ): ArchiveJourneyDto => {
    const first = points[0];
    const last = points[points.length - 1];
    return {
      index,
      day: '2026-12-31',
      start_ts: first.ts,
      end_ts: last.ts,
      start_lat: first.lat,
      start_lon: first.lon,
      end_lat: last.lat,
      end_lon: last.lon,
      start_label: null,
      end_label: null,
      start_place_kind: null,
      end_place_kind: null,
      distance_m: 1000,
      duration_s: 60,
      max_speed_mps: 30,
      avg_speed_mps: avgSpeedMps,
      capture_keys: [],
      anomaly_count: 0,
      points,
    };
  };

  it('builds one continuous LineString per journey and deduplicates stationary points', () => {
    const j1 = makeJourney(0, [
      { ts: 1, lat: 43.7, lon: -79.4, speed_mps: 10, bearing: 90 },
      { ts: 2, lat: 43.7, lon: -79.4, speed_mps: 10, bearing: 90 },
      { ts: 3, lat: 43.701, lon: -79.399, speed_mps: 12, bearing: 90 },
    ], 11);
    const stationaryOnly = makeJourney(1, [
      { ts: 1, lat: 43.7, lon: -79.4, speed_mps: 0, bearing: 0 },
      { ts: 2, lat: 43.7, lon: -79.4, speed_mps: 0, bearing: 0 },
    ], 0);

    const fc = buildContinuousRouteGeoJson([j1, stationaryOnly]);
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0].properties).toEqual({ journey_index: 0, avg_speed_mps: 11 });
    expect(fc.features[0].geometry.coordinates).toEqual([
      [-79.4, 43.7],
      [-79.399, 43.701],
    ]);
  });

  it('coalesces consecutive speed buckets including >=28 m/s and shares junction vertices', () => {
    const j = makeJourney(2, [
      { ts: 0, lat: 43.7, lon: -79.4, speed_mps: 28, bearing: 90 },
      { ts: 1, lat: 43.7, lon: -79.399, speed_mps: 29, bearing: 90 },
      { ts: 2, lat: 43.7, lon: -79.399, speed_mps: 31, bearing: 90 },
      { ts: 3, lat: 43.7, lon: -79.398, speed_mps: 33, bearing: 90 },
      { ts: 4, lat: 43.7, lon: -79.397, speed_mps: 8.2, bearing: 90 },
      { ts: 5, lat: 43.7, lon: -79.396, speed_mps: 7.6, bearing: 90 },
    ]);

    const fc = buildSpeedRouteGeoJson([j]);
    expect(fc.features).toHaveLength(2);

    expect(fc.features[0].properties).toEqual({ journey_index: 2, speed_mps: 28, ts: 1 });
    expect(fc.features[0].geometry.coordinates).toEqual([
      [-79.4, 43.7],
      [-79.399, 43.7],
      [-79.398, 43.7],
    ]);

    expect(fc.features[1].properties).toEqual({ journey_index: 2, speed_mps: 8, ts: 4 });
    expect(fc.features[1].geometry.coordinates).toEqual([
      [-79.398, 43.7],
      [-79.397, 43.7],
      [-79.396, 43.7],
    ]);
  });
});

describe('SD nominal capacity & anomaly display helpers', () => {
  it('estimates standard nominal SD card sizes from used + free bytes', () => {
    expect(estimateNominalSdCapacityBytes(0)).toBeNull();
    expect(estimateNominalSdCapacityBytes(59.4e9)).toBe(64e9);
    expect(estimateNominalSdCapacityBytes(119e9)).toBe(128e9);
    expect(estimateNominalSdCapacityBytes(238e9)).toBe(256e9);
    expect(estimateNominalSdCapacityBytes(476e9)).toBe(512e9);
    expect(estimateNominalSdCapacityBytes(931e9)).toBe(1000e9);
    expect(estimateNominalSdCapacityBytes(20e9)).toBeNull();
  });

  it('formats anomaly labels, journey badges, and capture anomaly chips consistently', () => {
    expect(anomalyDisplayMeta('hard_brake')).toEqual({ label: 'Hard Brake', severity: 'danger', pinClass: 'bg-red-500' });
    expect(anomalyDisplayMeta('hard_accel')).toEqual({ label: 'Hard Accel', severity: 'warn', pinClass: 'bg-amber-400' });
    expect(formatAnomalyTooltip({ kind: 'hard_accel', peak_g: 0.52 })).toBe('Hard Accel 0.52g');
    expect(formatAnomalyTooltip({ kind: 'hard_brake', peak_g: -0.61 })).toBe('Hard Brake -0.61g');

    expect(journeyAnomalyBadges({ anomaly_count: 0, brake_count: 0, accel_count: 0 })).toEqual([]);
    expect(journeyAnomalyBadges({ anomaly_count: 1, brake_count: 0, accel_count: 1 })).toEqual([
      { label: '1 hard accel', severity: 'warn', tooltip: '1 hard-acceleration event detected' },
    ]);
    expect(journeyAnomalyBadges({ anomaly_count: 3, brake_count: 1, accel_count: 2 }, true).map((b) => b.label)).toEqual([
      '1 brake',
      '2 accel',
    ]);
    expect(journeyAnomalyBadges({ anomaly_count: 2 })).toEqual([
      { label: '2 events', severity: 'warn', tooltip: 'Detected GPS driving anomalies' },
    ]);

    const anoms: ClipAnomalyDto[] = [
      { id: 1, clip_id: 1, queue_id: null, ts: 10, kind: 'hard_accel', peak_g: 0.52, speed_mps: 20, lat: 43.7, lon: -79.4 },
      { id: 2, clip_id: 1, queue_id: null, ts: 20, kind: 'hard_brake', peak_g: -0.58, speed_mps: 12, lat: 43.7, lon: -79.4 },
      { id: 3, clip_id: 1, queue_id: null, ts: 30, kind: 'hard_accel', peak_g: 0.44, speed_mps: 18, lat: 43.7, lon: -79.4 },
    ];
    expect(summarizeCaptureAnomalies(anoms)).toEqual([
      { label: 'Hard Brake', severity: 'danger', tooltip: 'Hard Brake -0.58g' },
      { label: '2 Hard Accel', severity: 'warn', tooltip: 'Hard Accel 0.52g, Hard Accel 0.44g' },
    ]);
  });
});
