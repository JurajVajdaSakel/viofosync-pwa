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

export async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.once('end', resolve);
    rs.once('error', reject);
  });
  return hash.digest('hex');
}

export async function buildSha256SumsManifest(
  files: ReadonlyArray<{ name: string; filePath: string }>,
): Promise<string> {
  const lines: string[] = [];
  for (const f of files) {
    const hash = await sha256File(f.filePath);
    lines.push(`${hash}  ${f.name}`);
  }
  return lines.join('\n') + (lines.length > 0 ? '\n' : '');
}

async function crc32AndSizeFile(filePath: string): Promise<{ crc: number; size: number }> {
  let crc = 0;
  let size = 0;
  await new Promise<void>((resolve, reject) => {
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      crc = zlib.crc32(buf, crc);
      size += buf.length;
    });
    rs.once('end', resolve);
    rs.once('error', reject);
  });
  return { crc: crc >>> 0, size };
}

function writeChunk(ws: fs.WriteStream, buf: Buffer): Promise<void> {
  if (ws.write(buf)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onDrain = () => {
      ws.off('error', onErr);
      resolve();
    };
    const onErr = (err: Error) => {
      ws.off('drain', onDrain);
      reject(err);
    };
    ws.once('drain', onDrain);
    ws.once('error', onErr);
  });
}

async function pipeFileToWriteStream(ws: fs.WriteStream, filePath: string): Promise<void> {
  const rs = fs.createReadStream(filePath);
  for await (const chunk of rs) {
    await writeChunk(ws, typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
}

export interface ZipEntryInput {
  name: string;
  filePath?: string;
  content?: Buffer;
}

interface PreparedZipMeta {
  nameBuf: Buffer;
  method: number;
  crc: number;
  compLen: number;
  rawLen: number;
  inMemoryData: Buffer | null;
}

async function prepareZipEntry(entry: ZipEntryInput): Promise<PreparedZipMeta> {
  const nameBuf = Buffer.from(entry.name, 'utf8');
  const store = entry.name.toLowerCase().endsWith('.mp4');
  if (store && entry.filePath && !entry.content) {
    const stat = await crc32AndSizeFile(entry.filePath);
    return { nameBuf, method: 0, crc: stat.crc, compLen: stat.size, rawLen: stat.size, inMemoryData: null };
  }
  const raw = entry.content ?? (await fs.promises.readFile(entry.filePath!));
  const data = store ? raw : zlib.deflateRawSync(raw);
  return { nameBuf, method: store ? 0 : 8, crc: zlib.crc32(raw) >>> 0, compLen: data.length, rawLen: raw.length, inMemoryData: data };
}

function buildLocalHeader(meta: PreparedZipMeta): Buffer {
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(meta.method, 8);
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(0x5421, 12);
  local.writeUInt32LE(meta.crc, 14);
  local.writeUInt32LE(meta.compLen, 18);
  local.writeUInt32LE(meta.rawLen, 22);
  local.writeUInt16LE(meta.nameBuf.length, 26);
  local.writeUInt16LE(0, 28);
  return local;
}

function buildCentralHeader(meta: PreparedZipMeta, offset: number): Buffer {
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(0, 8);
  cd.writeUInt16LE(meta.method, 10);
  cd.writeUInt16LE(0, 12);
  cd.writeUInt16LE(0x5421, 14);
  cd.writeUInt32LE(meta.crc, 16);
  cd.writeUInt32LE(meta.compLen, 20);
  cd.writeUInt32LE(meta.rawLen, 24);
  cd.writeUInt16LE(meta.nameBuf.length, 28);
  cd.writeUInt32LE(offset, 42);
  return cd;
}

/**
 * Zero-dependency streaming PKZIP writer using Node 24's built-in `zlib.crc32` &
 * `zlib.deflateRawSync`. Stores `.mp4` uncompressed (method 0) via streams so
 * multi-GB 4K exports stay well under 2 MB RAM, and deflates metadata text
 * (method 8). Stages atomically to `${outZipPath}.part`.
 */
export async function writeZipArchive(outZipPath: string, entries: readonly ZipEntryInput[]): Promise<void> {
  const tmpPath = `${outZipPath}.part`;
  const ws = fs.createWriteStream(tmpPath);
  const centralDir: Buffer[] = [];
  let offset = 0;

  try {
    for (const entry of entries) {
      const meta = await prepareZipEntry(entry);
      const local = buildLocalHeader(meta);
      await writeChunk(ws, local);
      await writeChunk(ws, meta.nameBuf);
      if (meta.inMemoryData !== null) await writeChunk(ws, meta.inMemoryData);
      else await pipeFileToWriteStream(ws, entry.filePath!);
      centralDir.push(buildCentralHeader(meta, offset), meta.nameBuf);
      offset += local.length + meta.nameBuf.length + meta.compLen;
    }

    const cdBuf = Buffer.concat(centralDir);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);

    await writeChunk(ws, cdBuf);
    await writeChunk(ws, eocd);
    await new Promise<void>((resolve, reject) => {
      ws.once('finish', resolve);
      ws.once('error', reject);
      ws.end();
    });
    fs.renameSync(tmpPath, outZipPath);
  } catch (err) {
    ws.destroy();
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}
