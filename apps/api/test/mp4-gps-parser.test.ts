import { describe, expect, it } from 'vitest';
import {
  detectGpsAnomalies,
  extractMp4GpsTrack,
  filterSpatialOutliers,
  generateGpx,
  matchesExcludedGeofence,
  parseMp4Duration,
  rebaseToFilenameClock,
} from '../src/gps/mp4-gps.js';
import { buildDayJourneysAndStops } from '../src/gps/journeys.js';
import { BufferRangeReader } from '../src/novatek/novatek.service.js';

function box(type: string, payload: Buffer): Buffer {
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32BE(payload.length + 8, 0);
  hdr.write(type, 4, 'latin1');
  return Buffer.concat([hdr, payload]);
}

function makeGpsFreeAtom(opts: {
  hour: number;
  minute: number;
  second: number;
  year: number;
  month: number;
  day: number;
  latRaw: number;
  latHemi: 'N' | 'S';
  lonRaw: number;
  lonHemi: 'E' | 'W';
  speedKnots: number;
  bearing: number;
  extraPrefixBytes?: number;
}): Buffer {
  const prefix = Buffer.alloc(opts.extraPrefixBytes ?? 0);
  const rec = Buffer.alloc(44);
  rec.writeUInt32LE(opts.hour, 0);
  rec.writeUInt32LE(opts.minute, 4);
  rec.writeUInt32LE(opts.second, 8);
  rec.writeUInt32LE(opts.year, 12);
  rec.writeUInt32LE(opts.month, 16);
  rec.writeUInt32LE(opts.day, 20);
  rec.write('A', 24, 'latin1');
  rec.write(opts.latHemi, 25, 'latin1');
  rec.write(opts.lonHemi, 26, 'latin1');
  rec.writeUInt8(0, 27);
  rec.writeFloatLE(opts.latRaw, 28);
  rec.writeFloatLE(opts.lonRaw, 32);
  rec.writeFloatLE(opts.speedKnots, 36);
  rec.writeFloatLE(opts.bearing, 40);

  const inner = Buffer.concat([Buffer.from('GPS '), prefix, rec]);
  return box('free', inner);
}

describe('binary MP4 duration, GPS extraction, outlier filtering & anomaly detection', () => {
  it('parses moov/mvhd v0 and v1 durations', async () => {
    const mvhdV0 = Buffer.alloc(24);
    mvhdV0.writeUInt8(0, 0);
    mvhdV0.writeUInt32BE(1000, 12);
    mvhdV0.writeUInt32BE(60_500, 16);
    const mp4V0 = box('moov', box('mvhd', mvhdV0));
    expect(await parseMp4Duration(new BufferRangeReader(mp4V0))).toBeCloseTo(60.5, 3);

    const mvhdV1 = Buffer.alloc(36);
    mvhdV1.writeUInt8(1, 0);
    mvhdV1.writeUInt32BE(1000, 20);
    mvhdV1.writeBigUInt64BE(120_250n, 24);
    const mp4V1 = box('moov', box('mvhd', mvhdV1));
    expect(await parseMp4Duration(new BufferRangeReader(mp4V1))).toBeCloseTo(120.25, 3);
  });

  it('extracts A329S variable-offset GPS atoms, filters spikes, rebases clock, and detects hard braking', async () => {
    const ftyp = box('ftyp', Buffer.alloc(8));
    // Speeds: 20 m/s (~38.88 kn) -> 20 -> 14 -> 8 m/s (-0.61g braking!)
    const atoms = [
      makeGpsFreeAtom({
        hour: 18,
        minute: 0,
        second: 0,
        year: 2026,
        month: 3,
        day: 15,
        latRaw: 4339.188,
        latHemi: 'N',
        lonRaw: 7922.992,
        lonHemi: 'W',
        speedKnots: 38.88,
        bearing: 90,
        extraPrefixBytes: 12, // variable offset like A329S
      }),
      makeGpsFreeAtom({
        hour: 18,
        minute: 0,
        second: 1,
        year: 2026,
        month: 3,
        day: 15,
        latRaw: 4339.19,
        latHemi: 'N',
        lonRaw: 7922.99,
        lonHemi: 'W',
        speedKnots: 27.2,
        bearing: 90,
        extraPrefixBytes: 12,
      }),
      makeGpsFreeAtom({
        hour: 18,
        minute: 0,
        second: 2,
        year: 2026,
        month: 3,
        day: 15,
        latRaw: 4339.192,
        latHemi: 'N',
        lonRaw: 7922.988,
        lonHemi: 'W',
        speedKnots: 15.5,
        bearing: 90,
        extraPrefixBytes: 12,
      }),
    ];

    // Precompute atom positions before building moov/gps index
    const indexPayload = Buffer.alloc(atoms.length * 8);
    let offset = ftyp.length;
    for (let i = 0; i < atoms.length; i++) {
      indexPayload.writeUInt32BE(offset, i * 8);
      indexPayload.writeUInt32BE(atoms[i].length, i * 8 + 4);
      offset += atoms[i].length;
    }
    const moov = box('moov', box('gps ', indexPayload));
    const mp4 = Buffer.concat([ftyp, ...atoms, moov]);

    // Filename says 14:00:00 (4h behind UTC 18:00:00)
    const filenameWall = Math.floor(Date.UTC(2026, 2, 15, 14, 0, 0) / 1000);
    const pts = await extractMp4GpsTrack(new BufferRangeReader(mp4), filenameWall);
    expect(pts).toHaveLength(3);
    expect(pts[0].ts).toBe(filenameWall);
    expect(pts[0].lat).toBeCloseTo(43.6531, 3);
    expect(pts[0].lon).toBeCloseTo(-79.3832, 3);

    // Parallel bounded extraction preserves exact point order and values
    const ptsParallel = await extractMp4GpsTrack(new BufferRangeReader(mp4), filenameWall, { concurrency: 2 });
    expect(ptsParallel).toEqual(pts);

    const anomalies = detectGpsAnomalies(pts, { brakeThresholdG: -0.45 });
    expect(anomalies.length).toBeGreaterThanOrEqual(1);
    expect(anomalies[0].kind).toBe('hard_brake');
    expect(anomalies[0].peakG).toBeLessThanOrEqual(-0.45);

    const gpx = generateGpx(pts);
    expect(gpx).toContain('<gpx version="1.0"');
    expect(gpx).toContain('<trkpt');
  });

  it('drops spatial spike outliers and detects excluded geofence dwell', () => {
    const base = [
      { ts: 1, lat: 43.65, lon: -79.38, speedMps: 5, bearing: 0 },
      { ts: 2, lat: 43.6501, lon: -79.3801, speedMps: 5, bearing: 0 },
      { ts: 3, lat: 44.1, lon: -79.9, speedMps: 5, bearing: 0 }, // spike >2km away
      { ts: 4, lat: 43.6502, lon: -79.3802, speedMps: 5, bearing: 0 },
      { ts: 5, lat: 43.6503, lon: -79.3803, speedMps: 5, bearing: 0 },
    ];
    const clean = filterSpatialOutliers(base);
    expect(clean).toHaveLength(4);
    expect(clean.some((p) => p.ts === 3)).toBe(false);

    const hit = matchesExcludedGeofence(clean, [
      { name: 'Home Garage', lat: 43.6501, lon: -79.3801, radius_m: 100, exclude_recordings: true, is_home: true },
    ]);
    expect(hit).toBe('Home Garage');

    const rebased = rebaseToFilenameClock(clean, 500);
    expect(rebased[0].ts).toBe(1); // |delta| = 499s < 900s snaps to 0
  });

  it('counts hard_brake and hard_accel separately per journey in buildDayJourneysAndStops', () => {
    const pts = [
      { ts: 100, lat: 43.7, lon: -79.4, speedMps: 10, bearing: 90 },
      { ts: 110, lat: 43.7, lon: -79.395, speedMps: 20, bearing: 90 },
      { ts: 120, lat: 43.7, lon: -79.39, speedMps: 15, bearing: 90 },
    ];
    const { journeys } = buildDayJourneysAndStops(
      pts,
      '2026-12-31',
      [100],
      [
        { ts: 105, kind: 'hard_accel' },
        { ts: 112, kind: 'hard_brake' },
        { ts: 118, kind: 'hard_accel' },
      ],
      () => ({ label: null, kind: null }),
    );
    expect(journeys).toHaveLength(1);
    expect(journeys[0]).toMatchObject({ anomaly_count: 3, brake_count: 1, accel_count: 2 });
  });
});
