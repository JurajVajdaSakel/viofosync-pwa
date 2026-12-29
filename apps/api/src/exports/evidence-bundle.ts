import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import type { ClipAnomalyDto } from '@viofosync/shared';
import type { GpsPoint } from '../gps/mp4-gps.js';

function pad(n: number, w = 2): string {
  return String(Math.floor(n)).padStart(w, '0');
}

function fmtSrtTime(sec: number): string {
  const s = Math.max(0, sec);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${pad(hh)}:${pad(mm)}:${pad(ss)},${pad(ms, 3)}`;
}

function sliceAndSortPoints(points: readonly GpsPoint[], inTs: number, outTs: number): GpsPoint[] {
  return points.filter((p) => p.ts >= inTs && p.ts <= outTs).sort((a, b) => a.ts - b.ts);
}

export function buildSrtSubtitles(
  points: readonly GpsPoint[],
  inTs: number,
  outTs: number,
  units: 'km' | 'miles' = 'km',
): string {
  const slice = sliceAndSortPoints(points, inTs, outTs);
  const factor = units === 'miles' ? 2.236936 : 3.6;
  const label = units === 'miles' ? 'mph' : 'km/h';
  const blocks: string[] = [];
  slice.forEach((p, idx) => {
    const startS = p.ts - inTs;
    const endS = idx + 1 < slice.length ? Math.max(startS + 0.5, slice[idx + 1].ts - inTs) : Math.min(outTs - inTs, startS + 1);
    const iso = new Date(p.ts * 1000).toISOString().replace('T', ' ').slice(0, 19);
    blocks.push(
      `${idx + 1}\n${fmtSrtTime(startS)} --> ${fmtSrtTime(endS)}\n${Math.round(p.speedMps * factor)} ${label} | ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)} | ${iso}`,
    );
  });
  return blocks.join('\n\n') + (blocks.length > 0 ? '\n' : '');
}

export function buildTelemetryCsv(points: readonly GpsPoint[], inTs: number, outTs: number): string {
  const slice = sliceAndSortPoints(points, inTs, outTs);
  const lines = ['timestamp_unix,iso_utc,lat,lon,speed_mps,speed_kmh,bearing'];
  for (const p of slice) {
    lines.push(
      `${p.ts},${new Date(p.ts * 1000).toISOString()},${p.lat.toFixed(6)},${p.lon.toFixed(6)},${p.speedMps.toFixed(2)},${(p.speedMps * 3.6).toFixed(2)},${p.bearing.toFixed(1)}`,
    );
  }
  return lines.join('\n') + '\n';
}

export function buildEvidenceGeoJson(
  points: readonly GpsPoint[],
  anomalies: readonly ClipAnomalyDto[],
  inTs: number,
  outTs: number,
): string {
  const slice = sliceAndSortPoints(points, inTs, outTs);
  const features: unknown[] = [];
  if (slice.length >= 2) {
    features.push({
      type: 'Feature',
      properties: { kind: 'route', start_ts: inTs, end_ts: outTs },
      geometry: { type: 'LineString', coordinates: slice.map((p) => [p.lon, p.lat]) },
    });
  }
  for (const a of anomalies) {
    if (a.ts < inTs || a.ts > outTs || a.lat === null || a.lon === null) continue;
    features.push({
      type: 'Feature',
      properties: { kind: a.kind, ts: a.ts, peak_g: a.peak_g, speed_mps: a.speed_mps },
      geometry: { type: 'Point', coordinates: [a.lon, a.lat] },
    });
  }
  return JSON.stringify({ type: 'FeatureCollection', features }, null, 2) + '\n';
}

export function buildSha256SumsManifest(files: ReadonlyArray<{ name: string; filePath: string }>): string {
  const lines: string[] = [];
  for (const f of files) {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(f.filePath)).digest('hex');
    lines.push(`${hash}  ${f.name}`);
  }
  return lines.join('\n') + (lines.length > 0 ? '\n' : '');
}

export interface ZipEntryInput {
  name: string;
  filePath?: string;
  content?: Buffer;
}

/**
 * Zero-dependency PKZIP writer using Node 24's built-in `zlib.crc32` &
 * `zlib.deflateRawSync`. Stores `.mp4` uncompressed (method 0) and deflates
 * metadata text (method 8). Stages atomically to `${outZipPath}.part`.
 */
export function writeZipArchive(outZipPath: string, entries: readonly ZipEntryInput[]): void {
  const tmpPath = `${outZipPath}.part`;
  const parts: Buffer[] = [];
  const centralDir: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = entry.content ?? fs.readFileSync(entry.filePath!);
    const crc = zlib.crc32(raw) >>> 0;
    const store = entry.name.toLowerCase().endsWith('.mp4');
    const method = store ? 0 : 8;
    const data = store ? raw : zlib.deflateRawSync(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x5421, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, nameBuf, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x5421, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    centralDir.push(cd, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }

  const cdBuf = Buffer.concat(centralDir);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(tmpPath, Buffer.concat([...parts, cdBuf, eocd]));
  fs.renameSync(tmpPath, outZipPath);
}
