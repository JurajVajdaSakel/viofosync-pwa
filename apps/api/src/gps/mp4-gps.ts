import type { ByteRangeReader } from '../novatek/novatek.service.js';
import type { LocationPlace } from '@viofosync/shared';

export interface GpsPoint {
  ts: number; // unix seconds
  lat: number;
  lon: number;
  speedMps: number;
  bearing: number;
}

export interface DetectedAnomaly {
  ts: number;
  kind: 'hard_brake' | 'hard_accel';
  peakG: number;
  speedMps: number;
  lat: number;
  lon: number;
}

const KNOTS_TO_MPS = 0.514444;
const G_ACCEL = 9.80665;
const CLOCK_SNAP_S = 1800;
const OUTLIER_MIN_JUMP_M = 2000;
const OUTLIER_RETURN_RADIUS_M = 150;
const MAX_REASONABLE_SPEED_MPS = 85;

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function ddmmToDecimal(raw: number, hemi: string): number {
  const deg = Math.floor(Math.abs(raw) / 100);
  const min = Math.abs(raw) - deg * 100;
  let dec = deg + min / 60;
  if (hemi === 'S' || hemi === 'W') dec = -dec;
  return dec;
}

interface Mp4Box {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
}

async function listChildBoxes(
  reader: ByteRangeReader,
  start: number,
  end: number,
): Promise<Mp4Box[]> {
  const boxes: Mp4Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    const hdr = await reader.read(pos, Math.min(16, end - pos));
    if (hdr.length < 8) break;
    let size = hdr.readUInt32BE(0);
    const type = hdr.toString('latin1', 4, 8);
    let headerSize = 8;
    if (size === 1) {
      if (hdr.length < 16) break;
      size = Number(hdr.readBigUInt64BE(8));
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < headerSize || pos + size > end) break;
    boxes.push({ type, offset: pos, size, headerSize });
    pos += size;
  }
  return boxes;
}

/**
 * Parses `moov/mvhd` duration (v0 and v1), ignoring all-1s sentinels.
 */
export async function parseMp4Duration(reader: ByteRangeReader): Promise<number | null> {
  const total = await reader.size();
  const top = await listChildBoxes(reader, 0, total);
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) return null;
  const children = await listChildBoxes(reader, moov.offset + moov.headerSize, moov.offset + moov.size);
  const mvhd = children.find((b) => b.type === 'mvhd');
  if (!mvhd) return null;
  const payload = await reader.read(mvhd.offset + mvhd.headerSize, Math.min(36, mvhd.size - mvhd.headerSize));
  if (payload.length < 20) return null;
  const version = payload.readUInt8(0);
  if (version === 0) {
    const timescale = payload.readUInt32BE(12);
    const duration = payload.readUInt32BE(16);
    if (timescale === 0 || duration === 0xffffffff) return null;
    return duration / timescale;
  }
  if (version === 1 && payload.length >= 32) {
    const timescale = payload.readUInt32BE(20);
    const duration = payload.readBigUInt64BE(24);
    if (timescale === 0 || duration === 0xffffffffffffffffn) return null;
    return Number(duration) / timescale;
  }
  return null;
}

function hasGpsAtomSignature(buf: Buffer): boolean {
  if (buf.length < 48) return false;
  const magic = buf.toString('latin1', 4, 8);
  const innerMagic = buf.length >= 16 ? buf.toString('latin1', 8, 12) : '';
  return (magic === 'free' && (buf.includes('GPS ') || innerMagic === 'GPS ')) || buf.includes('GPS ');
}

function findAsewRecordOffset(buf: Buffer): number {
  for (let ptr = buf.length - 20; ptr >= 24; ptr--) {
    if (buf[ptr] !== 0x41 /* 'A' */) continue;
    const latH = buf[ptr + 1];
    const lonH = buf[ptr + 2];
    if ((latH === 0x4e || latH === 0x53) && (lonH === 0x45 || lonH === 0x57)) {
      return ptr - 24;
    }
  }
  return -1;
}

function isValidAtomTime(year: number, month: number, day: number, hour: number, minute: number, second: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour <= 23 && minute <= 59 && second <= 59 && year >= 1990;
}

function decodeGpsRecordAt(buf: Buffer, baseOffset: number): GpsPoint | null {
  if (baseOffset < 0 || baseOffset + 44 > buf.length) return null;
  const hour = buf.readUInt32LE(baseOffset);
  const minute = buf.readUInt32LE(baseOffset + 4);
  const second = buf.readUInt32LE(baseOffset + 8);
  const yearRaw = buf.readUInt32LE(baseOffset + 12);
  const month = buf.readUInt32LE(baseOffset + 16);
  const day = buf.readUInt32LE(baseOffset + 20);
  if (buf[baseOffset + 24] !== 0x41 /* 'A' */) return null;

  const year = yearRaw < 100 ? 2000 + yearRaw : yearRaw;
  if (!isValidAtomTime(year, month, day, hour, minute, second)) return null;

  const lat = ddmmToDecimal(buf.readFloatLE(baseOffset + 28), String.fromCharCode(buf[baseOffset + 25]));
  const lon = ddmmToDecimal(buf.readFloatLE(baseOffset + 32), String.fromCharCode(buf[baseOffset + 26]));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  if (lat === 0 && lon === 0) return null;

  const speedKnots = buf.readFloatLE(baseOffset + 36);
  const bearing = buf.readFloatLE(baseOffset + 40);
  const speedMps = Number.isFinite(speedKnots) && speedKnots >= 0 ? speedKnots * KNOTS_TO_MPS : 0;
  if (speedMps > MAX_REASONABLE_SPEED_MPS) return null;

  const ts = Math.floor(Date.UTC(year, month - 1, day, hour, minute, second) / 1000);
  return { ts, lat, lon, speedMps, bearing: Number.isFinite(bearing) ? bearing : 0 };
}

/**
 * Parses a single Viofo `free` + `GPS ` atom chunk using Buffer/DataView.
 * Supports both fixed-offset legacy layout and A329S+ variable-offset layout
 * (backward `A[NS][EW]` signature scan).
 */
export function parseGpsAtom(buf: Buffer): GpsPoint | null {
  if (!hasGpsAtomSignature(buf)) return null;
  const baseOffset = findAsewRecordOffset(buf);
  return decodeGpsRecordAt(buf, baseOffset);
}

/**
 * 5-point median spatial outlier filter: drops points that teleport >2km away
 * and return within 150m of the neighborhood median.
 */
export function filterSpatialOutliers(points: readonly GpsPoint[]): GpsPoint[] {
  if (points.length < 5) return [...points];
  const out: GpsPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const start = Math.max(0, i - 2);
    const end = Math.min(points.length, i + 3);
    const neighbors = points.slice(start, end);
    const medLat = [...neighbors].sort((a, b) => a.lat - b.lat)[Math.floor(neighbors.length / 2)].lat;
    const medLon = [...neighbors].sort((a, b) => a.lon - b.lon)[Math.floor(neighbors.length / 2)].lon;
    const distFromMed = haversineMeters(points[i].lat, points[i].lon, medLat, medLon);
    if (distFromMed > OUTLIER_MIN_JUMP_M) {
      // Confirm the neighbors themselves agree within return radius
      const closeNeighbors = neighbors.filter(
        (n, idx) => start + idx !== i && haversineMeters(n.lat, n.lon, medLat, medLon) <= OUTLIER_RETURN_RADIUS_M,
      );
      if (closeNeighbors.length >= 2) continue;
    }
    out.push(points[i]);
  }
  return out;
}

/**
 * Rebase atom clock onto the filename's wall-clock timestamp snapped to
 * 30-minute TZ granularity (firmware varies between UTC and local clock).
 */
export function rebaseToFilenameClock(points: readonly GpsPoint[], filenameUtcWallTs: number | null): GpsPoint[] {
  if (filenameUtcWallTs === null || points.length === 0) return [...points];
  const moving = points.filter((p) => p.speedMps > 0.5);
  const sample = moving.length > 0 ? moving : points;
  const diffs = sample.map((p) => p.ts - filenameUtcWallTs).sort((a, b) => a - b);
  const median = diffs[Math.floor(diffs.length / 2)];
  const deltaS = Math.round(median / CLOCK_SNAP_S) * CLOCK_SNAP_S;
  if (deltaS === 0) return [...points];
  return points.map((p) => ({ ...p, ts: p.ts - deltaS }));
}

export async function extractMp4GpsTrack(
  reader: ByteRangeReader,
  filenameUtcWallTs: number | null = null,
  opts: { concurrency?: number } = {},
): Promise<GpsPoint[]> {
  const total = await reader.size();
  const top = await listChildBoxes(reader, 0, total);
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) return [];
  const children = await listChildBoxes(reader, moov.offset + moov.headerSize, moov.offset + moov.size);
  const gpsIndex = children.find((b) => b.type === 'gps ');
  if (!gpsIndex) return [];

  const idxPayload = await reader.read(gpsIndex.offset + gpsIndex.headerSize, gpsIndex.size - gpsIndex.headerSize);
  const entries: Array<{ pos: number; size: number }> = [];
  // Skip 8-byte header inside `gps ` box if present (version/flags + count); scan aligned 8B pairs
  let startOff = 0;
  if (idxPayload.length >= 16) {
    const firstPos = idxPayload.readUInt32BE(0);
    const firstSize = idxPayload.readUInt32BE(4);
    if (firstPos < 16 || firstPos + firstSize > total) {
      startOff = 8;
    }
  }
  for (let off = startOff; off + 8 <= idxPayload.length; off += 8) {
    const pos = idxPayload.readUInt32BE(off);
    const size = idxPayload.readUInt32BE(off + 4);
    if (pos > 0 && size >= 48 && pos + size <= total) {
      entries.push({ pos, size });
    }
  }

  const concurrency = Math.max(1, Math.min(3, Math.floor(opts.concurrency ?? 1)));
  const decoded: Array<GpsPoint | null> = new Array(entries.length).fill(null);
  let nextIdx = 0;
  const worker = async () => {
    while (nextIdx < entries.length) {
      const idx = nextIdx++;
      const entry = entries[idx];
      const chunk = await reader.read(entry.pos, entry.size);
      if (chunk.length < entry.size) continue;
      if (chunk.readUInt32BE(0) !== entry.size) continue;
      decoded[idx] = parseGpsAtom(chunk);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, entries.length)) }, () => worker()));

  const rawPoints = decoded.filter((pt): pt is GpsPoint => pt !== null);
  const filtered = filterSpatialOutliers(rawPoints);
  return rebaseToFilenameClock(filtered, filenameUtcWallTs);
}

export function detectGpsAnomalies(
  points: readonly GpsPoint[],
  opts: { brakeThresholdG?: number; accelThresholdG?: number } = {},
): DetectedAnomaly[] {
  const brakeG = opts.brakeThresholdG ?? -0.45;
  const accelG = opts.accelThresholdG ?? 0.4;
  const anomalies: DetectedAnomaly[] = [];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const dt = curr.ts - prev.ts;
    if (dt < 0.5 || dt > 2.5) continue;
    const g = (curr.speedMps - prev.speedMps) / dt / G_ACCEL;
    if (g <= brakeG) {
      anomalies.push({
        ts: curr.ts,
        kind: 'hard_brake',
        peakG: Math.round(g * 100) / 100,
        speedMps: curr.speedMps,
        lat: curr.lat,
        lon: curr.lon,
      });
    } else if (g >= accelG) {
      anomalies.push({
        ts: curr.ts,
        kind: 'hard_accel',
        peakG: Math.round(g * 100) / 100,
        speedMps: curr.speedMps,
        lat: curr.lat,
        lon: curr.lon,
      });
    }
  }
  return anomalies;
}

export function matchesExcludedGeofence(
  points: readonly GpsPoint[],
  locations: readonly LocationPlace[],
): string | null {
  const zones = locations.filter((l) => l.exclude_recordings);
  if (zones.length === 0 || points.length === 0) return null;
  for (const z of zones) {
    const allInside = points.every((p) => haversineMeters(p.lat, p.lon, z.lat, z.lon) <= z.radius_m);
    if (allInside) return z.name;
  }
  return null;
}

export function generateGpx(points: readonly GpsPoint[]): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.0" creator="viofosync-v3" xmlns="http://www.topografix.com/GPX/1/0">',
    '  <trk><trkseg>',
  ];
  for (const p of points) {
    const iso = new Date(p.ts * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    lines.push(
      `    <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">` +
        `<time>${iso}</time>` +
        `<speed>${p.speedMps.toFixed(3)}</speed>` +
        `<course>${p.bearing.toFixed(2)}</course>` +
        `</trkpt>`,
    );
  }
  lines.push('  </trkseg></trk>', '</gpx>');
  return `${lines.join('\n')}\n`;
}
