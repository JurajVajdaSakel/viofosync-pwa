import { describe, expect, it } from 'vitest';
import {
  CAMERAS,
  DESTRUCTIVE_CMDS,
  EXPORT_JOB_TYPES,
  MASKED_SECRET,
  PAIR_TOLERANCE_S,
  SaveEditorProjectSchema,
  SettingsSchema,
  clampTrimBounds,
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
