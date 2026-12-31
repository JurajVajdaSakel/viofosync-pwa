import fs from 'node:fs';
import path from 'node:path';
import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import {
  groupCaptures,
  groupingSubdir,
  isGpsCamera,
  isRoSource,
  pairSlotOf,
  parseViofoFilename,
  resolveDayKey,
  type ArchiveCaptureGroupDto,
  type ArchiveClipSlotDto,
  type ArchiveDayCardDto,
  type ArchiveDayDetailDto,
  type ArchiveEventKind,
  type ArchiveSummaryDto,
  type CameraChannel,
  type ClipAnomalyDto,
  type JourneyListItemDto,
} from '@viofosync/shared';
import { CamerasService } from '../cameras/cameras.service.js';
import { purgeClipArtifactsAndRows } from '../common/clip-cleanup.js';
import { SettingsService } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';
import { GeocodeService } from '../gps/geocode.service.js';
import { buildDayJourneysAndStops, parseGpxFile } from '../gps/journeys.js';
import { detectGpsAnomalies, extractMp4GpsTrack, generateGpx, type GpsPoint } from '../gps/mp4-gps.js';
import { HubService } from '../hub/hub.service.js';
import { DeriveService } from '../media/derive.service.js';
import { FileRangeReader } from '../novatek/novatek.service.js';

const SKIP_DIRS = new Set(['.thumbs', '.filmstrips', '.exports', '.triage', '.proxies', '.waveforms', '.import-staging']);
const STAGING_DIRNAME = '.import-staging';
const FALLBACK_DEFAULT_S = 60;
const FALLBACK_MAX_S = 300;
const SQL_DAY_EXPR = "COALESCE(day_key, date(timestamp, 'unixepoch', 'localtime'))";

interface ClipRow {
  id: number;
  path: string;
  basename: string;
  group_name: string | null;
  day_key?: string | null;
  timestamp: number;
  camera: string;
  sequence: number;
  event_type: string | null;
  event_kind: string | null;
  size_bytes: number | null;
  has_gpx: number;
  gps_examined: number;
  locked: number;
  duration_s: number | null;
  camera_id: number | null;
}

export interface DayListFilters {
  from?: string;
  to?: string;
  driving?: boolean;
  parking?: boolean;
  ro?: boolean;
  cameraId?: number;
  sort?: 'asc' | 'desc';
  page?: number;
  perPage?: number;
}

function dayKeyOf(row: ClipRow): string {
  return resolveDayKey(row.basename, row.group_name, row.timestamp, row.day_key);
}

function eventKindOf(row: ClipRow): ArchiveEventKind {
  if (row.event_kind === 'ro' || row.event_type === 'ro' || isRoSource(row.path)) return 'ro';
  if (row.event_kind === 'event') return 'event';
  if (row.event_kind === 'parking' || row.event_type === 'parking') return 'parking';
  const parsed = parseViofoFilename(row.basename);
  return parsed?.eventType === 'event' ? 'event' : parsed?.eventType === 'parking' ? 'parking' : 'normal';
}

function assignChannelDurations(list: readonly ClipRow[], out: Map<number, number>): void {
  const sorted = [...list].sort((a, b) => a.timestamp - b.timestamp);
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    if (r.duration_s && r.duration_s > 0) {
      out.set(r.id, r.duration_s);
      continue;
    }
    const next = sorted[i + 1];
    const gap = next ? next.timestamp - r.timestamp : FALLBACK_DEFAULT_S;
    out.set(r.id, gap > 0 && gap <= FALLBACK_MAX_S ? gap : FALLBACK_DEFAULT_S);
  }
}

function computeFallbackDurations(rows: readonly ClipRow[]): Map<number, number> {
  const byChannel = new Map<string, ClipRow[]>();
  for (const r of rows) {
    const ch = pairSlotOf(r.camera);
    const list = byChannel.get(ch) ?? [];
    list.push(r);
    byChannel.set(ch, list);
  }
  const durations = new Map<number, number>();
  for (const list of byChannel.values()) assignChannelDurations(list, durations);
  return durations;
}

function buildKindWhere(filters: DayListFilters): string | null {
  const driving = filters.driving !== false;
  const parking = filters.parking !== false;
  const ro = filters.ro !== false;
  if (driving && parking && ro) return null;
  if (!driving && !parking && !ro) return '1 = 0';
  const clauses: string[] = [];
  if (driving) clauses.push("(event_type IN ('normal', 'event') OR event_type IS NULL)");
  if (parking) clauses.push("event_type = 'parking'");
  if (ro) clauses.push("event_type = 'ro'");
  return clauses.length === 1 ? clauses[0] : `(${clauses.join(' OR ')})`;
}

@Injectable()
export class ArchiveService implements OnModuleInit {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(HubService) private readonly hub: HubService,
    @Inject(DeriveService) private readonly derive: DeriveService,
    @Inject(GeocodeService) private readonly geocode: GeocodeService,
    @Inject(CamerasService) private readonly cameras: CamerasService,
  ) {}

  onModuleInit(): void {
    if (process.env.VIOFOSYNC_DISABLE_WORKERS === '1') return;
    setImmediate(() => {
      this.recoverStaging();
      this.scan();
    });
  }

  recoverStaging(rootDir?: string): number {
    const root = rootDir ?? this.settings.get().recordings;
    const stagingDir = path.join(root, STAGING_DIRNAME);
    if (!fs.existsSync(stagingDir)) return 0;

    let recovered = 0;
    const grouping = this.settings.get().GROUPING;
    for (const entry of fs.readdirSync(stagingDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const src = path.join(stagingDir, entry.name);
      if (entry.name.endsWith('.part')) {
        try {
          fs.unlinkSync(src);
        } catch {
          // Ignore
        }
        continue;
      }
      const parsed = parseViofoFilename(entry.name);
      if (!parsed) continue;
      const destDir = path.join(root, groupingSubdir(parsed.timestamp, grouping, false));
      const dest = path.join(destDir, parsed.basename);
      const srcSize = fs.statSync(src).size;
      if (fs.existsSync(dest) && fs.statSync(dest).size === srcSize) {
        fs.unlinkSync(src);
        continue;
      }
      fs.mkdirSync(destDir, { recursive: true });
      fs.renameSync(src, dest);
      recovered += 1;
    }
    return recovered;
  }

  private indexFile(
    full: string,
    root: string,
    dir: string,
    nowSec: number,
    defaultCameraId: number | null,
    upsert: { run: (...args: unknown[]) => unknown },
  ): string | null {
    const parsed = parseViofoFilename(path.basename(full));
    if (!parsed) return null;
    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(full).size;
    } catch {
      return null;
    }
    const isRo = isRoSource(full);
    const relDir = path.relative(root, dir);
    const hasGpx = fs.existsSync(`${full}.gpx`) ? 1 : 0;
    const eventType = isRo ? 'ro' : parsed.eventType === 'parking' ? 'parking' : 'normal';
    const eventKind = isRo ? 'ro' : parsed.eventType;
    upsert.run(
      full,
      parsed.basename,
      relDir === '' ? null : relDir,
      parsed.dayKey,
      parsed.timestamp,
      parsed.camera,
      parsed.sequence,
      eventType,
      eventKind,
      sizeBytes,
      hasGpx,
      nowSec,
      defaultCameraId,
    );
    return full;
  }

  private indexClipGpxAnomalies(row: ClipRow, brakeG: number): void {
    const gpxPath = `${row.path}.gpx`;
    if (!fs.existsSync(gpxPath)) return;
    const parsed = parseViofoFilename(row.basename);
    const pts = parseGpxFile(gpxPath, row.timestamp ?? parsed?.timestamp ?? null);
    const anomalies = detectGpsAnomalies(pts, { brakeThresholdG: brakeG });
    this.db.sqlite.prepare('DELETE FROM clip_anomalies WHERE clip_id = ?').run(row.id);
    if (anomalies.length > 0) {
      const ins = this.db.sqlite.prepare(
        'INSERT INTO clip_anomalies (clip_id, ts, kind, peak_g, speed_mps, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      for (const a of anomalies) {
        ins.run(row.id, a.ts, a.kind, a.peakG, a.speedMps, a.lat, a.lon);
      }
    }
    this.db.sqlite.prepare('UPDATE clip_index SET gps_examined = 1 WHERE id = ?').run(row.id);
  }

  private examineUnindexedGpx(): void {
    const brakeG = this.settings.get().ANOMALY_BRAKE_G;
    const pending = this.db.sqlite
      .prepare('SELECT * FROM clip_index WHERE has_gpx = 1 AND gps_examined = 0')
      .all() as ClipRow[];
    for (const r of pending) {
      if (isGpsCamera(r.camera)) this.indexClipGpxAnomalies(r, brakeG);
    }
  }

  private createClipUpsertStmt() {
    return this.db.sqlite.prepare(
      `INSERT INTO clip_index (
        path, basename, group_name, day_key, timestamp, camera, sequence,
        event_type, event_kind, size_bytes, has_gpx, scanned_at, camera_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        day_key = excluded.day_key,
        size_bytes = excluded.size_bytes,
        has_gpx = excluded.has_gpx,
        scanned_at = excluded.scanned_at,
        camera_id = COALESCE(clip_index.camera_id, excluded.camera_id)`,
    );
  }

  private recordScannedFile(
    full: string,
    fileName: string,
    root: string,
    dir: string,
    nowSec: number,
    defaultCameraId: number | null,
    upsert: { run: (...args: unknown[]) => unknown },
    prevRows: ReadonlyMap<string, { id: number; hasGpx: number; dayKey: string }>,
    seenPaths: string[],
    newIds: number[],
    dirtyDays: Set<string>,
  ): void {
    const indexed = this.indexFile(full, root, dir, nowSec, defaultCameraId, upsert);
    if (!indexed) return;
    seenPaths.push(indexed);
    const prev = prevRows.get(indexed);
    const hasGpxNow = fs.existsSync(`${indexed}.gpx`) ? 1 : 0;
    if (prev && prev.hasGpx === hasGpxNow) return;
    const parsed = parseViofoFilename(fileName);
    if (parsed) dirtyDays.add(parsed.dayKey);
    if (!prev) {
      const row = this.db.sqlite.prepare('SELECT id FROM clip_index WHERE path = ?').get(indexed) as { id: number } | undefined;
      if (row) newIds.push(row.id);
    }
  }

  private collectAffectedDaysForScan(
    prevRows: ReadonlyMap<string, { id: number; hasGpx: number; dayKey: string }>,
    root: string,
  ): { seenPaths: string[]; newIds: number[]; dirtyDays: Set<string> } {
    const seenPaths: string[] = [];
    const newIds: number[] = [];
    const dirtyDays = new Set<string>();
    const nowSec = Math.floor(Date.now() / 1000);
    const defaultCameraId = this.cameras.getDefaultId();
    const upsert = this.createClipUpsertStmt();

    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name));
          continue;
        }
        if (e.isFile() && e.name.toLowerCase().endsWith('.mp4')) {
          this.recordScannedFile(path.join(dir, e.name), e.name, root, dir, nowSec, defaultCameraId, upsert, prevRows, seenPaths, newIds, dirtyDays);
        }
      }
    };

    const tx = this.db.sqlite.transaction(() => walk(root));
    tx();
    return { seenPaths, newIds, dirtyDays };
  }

  scan(rootDir?: string): { indexed: number; pruned: number } {
    const root = rootDir ?? this.settings.get().recordings;
    if (!fs.existsSync(root)) return { indexed: 0, pruned: 0 };

    const existing = this.db.sqlite
      .prepare(`SELECT id, path, has_gpx, ${SQL_DAY_EXPR} AS dk FROM clip_index`)
      .all() as Array<{ id: number; path: string; has_gpx: number; dk: string }>;
    const prevMap = new Map(existing.map((r) => [r.path, { id: r.id, hasGpx: r.has_gpx, dayKey: r.dk }]));

    const { seenPaths, newIds, dirtyDays } = this.collectAffectedDaysForScan(prevMap, root);
    const seenSet = new Set(seenPaths);
    for (const [p, meta] of prevMap) {
      if (!seenSet.has(p)) dirtyDays.add(meta.dayKey);
    }

    const pruned = this.db.pruneClipIndexNotIn(seenPaths);
    this.examineUnindexedGpx();
    for (const id of newIds) this.derive.enqueue(id, 1);

    // Ensure any day with GPX that lacks journey_summaries gets built too
    const missingSummaryDays = this.db.sqlite
      .prepare(
        `SELECT DISTINCT ${SQL_DAY_EXPR} AS dk FROM clip_index
         WHERE has_gpx = 1 AND ${SQL_DAY_EXPR} NOT IN (SELECT DISTINCT day_key FROM journey_summaries)`,
      )
      .all() as Array<{ dk: string }>;
    for (const m of missingSummaryDays) dirtyDays.add(m.dk);

    for (const day of dirtyDays) this.refreshDayJourneySummaries(day);

    this.hub.broadcast({ type: 'archive_changed', data: { clip_count: seenPaths.length } });
    return { indexed: seenPaths.length, pruned };
  }

  indexSingleFile(fullPath: string, cameraId?: number | null): { id: number; dayKey: string } | null {
    if (!fs.existsSync(fullPath)) return null;
    const root = this.settings.get().recordings;
    const dir = path.dirname(fullPath);
    const nowSec = Math.floor(Date.now() / 1000);
    const targetCamId = cameraId ?? this.cameras.getDefaultId();
    const upsert = this.createClipUpsertStmt();
    const indexed = this.indexFile(fullPath, root, dir, nowSec, targetCamId, upsert);
    if (!indexed) return null;
    const row = this.db.sqlite.prepare('SELECT * FROM clip_index WHERE path = ?').get(indexed) as ClipRow | undefined;
    if (!row) return null;
    if (row.has_gpx && isGpsCamera(row.camera)) {
      this.indexClipGpxAnomalies(row, this.settings.get().ANOMALY_BRAKE_G);
    }
    this.derive.enqueue(row.id, 1);
    const dayKey = dayKeyOf(row);
    this.refreshDayJourneySummaries(dayKey);
    this.emitArchiveChanged();
    return { id: row.id, dayKey };
  }

  async extractGpsForArchive(force = false): Promise<{ scanned: number; extracted: number }> {
    const sql = force
      ? 'SELECT * FROM clip_index'
      : 'SELECT * FROM clip_index WHERE has_gpx = 0';
    const rows = this.db.sqlite.prepare(sql).all() as ClipRow[];
    const dirtyDays = new Set<string>();
    let scanned = 0;
    let extracted = 0;
    for (const r of rows) {
      if (!isGpsCamera(r.camera) || !fs.existsSync(r.path)) continue;
      scanned += 1;
      const fr = new FileRangeReader(r.path);
      try {
        const parsed = parseViofoFilename(r.basename);
        const pts = await extractMp4GpsTrack(fr, r.timestamp ?? parsed?.timestamp ?? null);
        if (pts.length > 0) {
          fs.writeFileSync(`${r.path}.gpx`, generateGpx(pts));
          this.db.sqlite.prepare('UPDATE clip_index SET has_gpx = 1, gps_examined = 0 WHERE id = ?').run(r.id);
          this.indexClipGpxAnomalies(r, this.settings.get().ANOMALY_BRAKE_G);
          dirtyDays.add(dayKeyOf(r));
          extracted += 1;
        }
      } finally {
        fr.close();
      }
    }
    for (const day of dirtyDays) this.refreshDayJourneySummaries(day);
    return { scanned, extracted };
  }

  getClipById(id: number): { id: number; path: string; basename: string; size_bytes: number | null } | null {
    const row = this.db.sqlite
      .prepare('SELECT id, path, basename, size_bytes FROM clip_index WHERE id = ?')
      .get(id) as { id: number; path: string; basename: string; size_bytes: number | null } | undefined;
    return row ?? null;
  }

  getSummary(): ArchiveSummaryDto {
    const row = this.db.sqlite
      .prepare(
        `SELECT
          COUNT(*) AS clip_count,
          COALESCE(SUM(size_bytes), 0) AS total_bytes,
          COUNT(DISTINCT ${SQL_DAY_EXPR}) AS day_count,
          MAX(${SQL_DAY_EXPR}) AS latest_day
         FROM clip_index`,
      )
      .get() as { clip_count: number; total_bytes: number; day_count: number; latest_day: string | null };
    const anomalyRow = this.db.sqlite.prepare('SELECT COUNT(*) AS n FROM clip_anomalies').get() as { n: number };
    return {
      clip_count: row.clip_count ?? 0,
      total_bytes: row.total_bytes ?? 0,
      day_count: row.day_count ?? 0,
      anomaly_count: anomalyRow.n ?? 0,
      latest_day: row.latest_day ?? null,
    };
  }

  private remoteCountsByDay(): { pending: Map<string, number>; skipped: Map<string, number> } {
    const rows = this.db.sqlite
      .prepare("SELECT filename, state, skip_reason FROM download_queue WHERE state IN ('pending', 'downloading', 'skipped')")
      .all() as Array<{ filename: string; state: string; skip_reason: string | null }>;
    const pending = new Map<string, number>();
    const skipped = new Map<string, number>();
    for (const r of rows) {
      const parsed = parseViofoFilename(r.filename);
      if (!parsed) continue;
      if (r.state === 'skipped' && r.skip_reason === 'geofence') {
        skipped.set(parsed.dayKey, (skipped.get(parsed.dayKey) ?? 0) + 1);
      } else if (r.state === 'pending' || r.state === 'downloading') {
        pending.set(parsed.dayKey, (pending.get(parsed.dayKey) ?? 0) + 1);
      }
    }
    return { pending, skipped };
  }

  private anomaliesByClipId(clipIds: readonly number[]): Map<number, ClipAnomalyDto[]> {
    const map = new Map<number, ClipAnomalyDto[]>();
    if (clipIds.length === 0) return map;
    const rows = this.db.queryByJsonList<ClipAnomalyDto>(
      'SELECT * FROM clip_anomalies WHERE clip_id IN (SELECT value FROM json_each(?)) ORDER BY ts ASC',
      clipIds.map(String),
    );
    for (const a of rows) {
      if (a.clip_id === null) continue;
      const list = map.get(a.clip_id) ?? [];
      list.push(a);
      map.set(a.clip_id, list);
    }
    return map;
  }

  private buildDayFilterClause(filters: DayListFilters): { wSql: string; params: unknown[] } {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.from) {
      where.push(`${SQL_DAY_EXPR} >= ?`);
      params.push(filters.from);
    }
    if (filters.to) {
      where.push(`${SQL_DAY_EXPR} <= ?`);
      params.push(filters.to);
    }
    if (filters.cameraId) {
      where.push('camera_id = ?');
      params.push(filters.cameraId);
    }
    const kindSql = buildKindWhere(filters);
    if (kindSql) where.push(kindSql);
    return { wSql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
  }

  private anomalyCountsByDay(days: readonly string[], cameraId?: number): Map<string, number> {
    const map = new Map<string, number>();
    if (days.length === 0) return map;
    const camClause = cameraId ? ' AND c.camera_id = ?' : '';
    const args: unknown[] = cameraId ? [JSON.stringify(days.map(String)), cameraId] : [JSON.stringify(days.map(String))];
    const rows = this.db.sqlite
      .prepare(
        `SELECT ${SQL_DAY_EXPR} AS dk, COUNT(*) AS n
         FROM clip_anomalies a
         JOIN clip_index c ON c.id = a.clip_id
         WHERE ${SQL_DAY_EXPR} IN (SELECT value FROM json_each(?))${camClause}
         GROUP BY dk`,
      )
      .all(...args) as Array<{ dk: string; n: number }>;
    for (const r of rows) map.set(r.dk, r.n);
    return map;
  }

  listDaysDetailed(filters: DayListFilters = {}): { total: number; page: number; per_page: number; days: ArchiveDayCardDto[] } {
    const { wSql, params } = this.buildDayFilterClause(filters);
    const totalRow = this.db.sqlite
      .prepare(`SELECT COUNT(DISTINCT ${SQL_DAY_EXPR}) AS n FROM clip_index ${wSql}`)
      .get(...params) as { n: number };
    const total = totalRow.n ?? 0;

    const page = Math.max(1, filters.page ?? 1);
    const perPage = Math.max(1, Math.min(100, filters.perPage ?? 50));
    const offset = (page - 1) * perPage;
    const dir = (filters.sort ?? 'desc') !== 'asc' ? 'DESC' : 'ASC';

    const aggRows = this.db.sqlite
      .prepare(
        `SELECT
          ${SQL_DAY_EXPR} AS day,
          COUNT(*) AS clip_count,
          SUM(CASE WHEN event_kind = 'ro' OR event_type = 'ro' THEN 1 ELSE 0 END) AS ro_count,
          SUM(CASE WHEN event_kind = 'parking' OR event_type = 'parking' THEN 1 ELSE 0 END) AS parking_count,
          SUM(CASE WHEN event_kind = 'event' THEN 1 ELSE 0 END) AS event_count,
          SUM(CASE WHEN (event_kind IS NULL OR event_kind NOT IN ('ro', 'parking')) AND (event_type IS NULL OR event_type NOT IN ('ro', 'parking')) THEN 1 ELSE 0 END) AS driving_count,
          SUM(CASE WHEN has_gpx = 1 THEN 1 ELSE 0 END) AS gpx_count,
          MIN(timestamp) AS first_ts,
          MAX(timestamp) AS last_ts,
          COALESCE(SUM(size_bytes), 0) AS total_bytes
         FROM clip_index
         ${wSql}
         GROUP BY day
         ORDER BY day ${dir}
         LIMIT ? OFFSET ?`,
      )
      .all(...params, perPage, offset) as Array<{
      day: string;
      clip_count: number;
      ro_count: number;
      parking_count: number;
      event_count: number;
      driving_count: number;
      gpx_count: number;
      first_ts: number | null;
      last_ts: number | null;
      total_bytes: number;
    }>;

    const remote = this.remoteCountsByDay();
    const anomCounts = this.anomalyCountsByDay(
      aggRows.map((r) => r.day),
      filters.cameraId,
    );
    const days: ArchiveDayCardDto[] = aggRows.map((r) => {
      const remPending = remote.pending.get(r.day) ?? 0;
      const denom = r.clip_count + remPending;
      return {
        day: r.day,
        clip_count: r.clip_count,
        driving_count: r.driving_count,
        parking_count: r.parking_count,
        ro_count: r.ro_count,
        event_count: r.event_count,
        anomaly_count: anomCounts.get(r.day) ?? 0,
        gpx_count: r.gpx_count,
        first_ts: r.first_ts,
        last_ts: r.last_ts,
        total_bytes: r.total_bytes,
        remote_count: remPending,
        geofence_skipped_count: remote.skipped.get(r.day) ?? 0,
        completion_pct: denom > 0 ? Math.round((r.clip_count / denom) * 100) : 100,
      };
    });
    return { total, page, per_page: perPage, days };
  }

  getAllDayRows(day: string): ClipRow[] {
    return this.db.sqlite
      .prepare(`SELECT * FROM clip_index WHERE ${SQL_DAY_EXPR} = ? ORDER BY timestamp ASC`)
      .all(day) as ClipRow[];
  }

  private toCaptureGroups(rows: readonly ClipRow[]): ArchiveCaptureGroupDto[] {
    const durations = computeFallbackDurations(rows);
    const anomaliesMap = this.anomaliesByClipId(rows.map((r) => r.id));
    const grouped = groupCaptures(rows, {
      timestamp: (r) => r.timestamp,
      kind: (r) => (eventKindOf(r) === 'parking' ? 'parking' : 'driving'),
      slot: (r) => pairSlotOf(r.camera),
    });

    return grouped.map((g) => {
      const slots: Partial<Record<CameraChannel, ArchiveClipSlotDto>> = {};
      const anomalies: ClipAnomalyDto[] = [];
      let maxDur = FALLBACK_DEFAULT_S;
      let kind: ArchiveEventKind = g.kind === 'parking' ? 'parking' : 'normal';
      const channels: CameraChannel[] = [];

      for (const [ch, r] of Object.entries(g.slots) as Array<[CameraChannel, ClipRow]>) {
        const presence = this.derive.artifactPresence(r.id);
        const clipAnoms = anomaliesMap.get(r.id) ?? [];
        const dur = durations.get(r.id) ?? FALLBACK_DEFAULT_S;
        if (dur > maxDur || channels.length === 0) maxDur = dur;
        const k = eventKindOf(r);
        if (k === 'ro') kind = 'ro';
        else if (k === 'event' && kind !== 'ro') kind = 'event';
        anomalies.push(...clipAnoms);
        channels.push(ch);
        slots[ch] = {
          id: r.id,
          basename: r.basename,
          camera: r.camera,
          channel: ch,
          timestamp: r.timestamp,
          duration_s: dur,
          size_bytes: r.size_bytes ?? 0,
          event_kind: k,
          locked: Boolean(r.locked),
          has_gpx: Boolean(r.has_gpx),
          ...presence,
          anomalies: clipAnoms,
        };
      }
      return { key_ts: g.keyTs, kind, duration_s: maxDur, slots, channels, anomalies };
    });
  }

  private buildDayDetailFromRows(day: string, rawRows: ClipRow[]): ArchiveDayDetailDto {
    const captures = this.toCaptureGroups(rawRows);
    const points: GpsPoint[] = [];
    for (const r of rawRows) {
      if (!r.has_gpx || !isGpsCamera(r.camera)) continue;
      const parsed = parseViofoFilename(r.basename);
      points.push(...parseGpxFile(`${r.path}.gpx`, r.timestamp ?? parsed?.timestamp ?? null));
    }
    const anomalyTs = captures.flatMap((c) => c.anomalies.map((a) => ({ ts: a.ts, kind: a.kind })));
    const { journeys, stops } = buildDayJourneysAndStops(
      points,
      day,
      captures.map((c) => ({ keyTs: c.key_ts, endTs: c.key_ts + c.duration_s })),
      anomalyTs,
      (lat, lon) => this.geocode.resolvePlaceInstant(lat, lon),
    );
    return { day, captures, journeys, stops };
  }

  getDayDetail(
    day: string,
    filters?: { driving?: boolean; parking?: boolean; ro?: boolean; cameraId?: number },
  ): ArchiveDayDetailDto {
    const rawRows = this.getAllDayRows(day).filter((r) => {
      if (filters?.cameraId && r.camera_id !== filters.cameraId) return false;
      const k = eventKindOf(r);
      if (k === 'ro') return filters?.ro !== false;
      if (k === 'parking') return filters?.parking !== false;
      return filters?.driving !== false;
    });
    return this.buildDayDetailFromRows(day, rawRows);
  }

  private toSummaryRow(
    day: string,
    camId: number | null,
    j: ArchiveDayDetailDto['journeys'][number],
    capByKey: ReadonlyMap<number, ArchiveCaptureGroupDto>,
    captures: readonly ArchiveCaptureGroupDto[],
  ): Record<string, unknown> {
    let matched = j.capture_keys
      .map((k) => capByKey.get(k))
      .filter((c): c is ArchiveCaptureGroupDto => Boolean(c));
    if (matched.length === 0) {
      matched = captures.filter((c) => c.key_ts + c.duration_s >= j.start_ts && c.key_ts <= j.end_ts);
    }
    const firstCap = matched[0];
    const previewClipId = firstCap?.slots.front?.id ?? Object.values(firstCap?.slots ?? {})[0]?.id ?? null;
    return {
      day_key: day,
      camera_id: camId,
      journey_idx: j.index,
      start_ts: j.start_ts,
      end_ts: j.end_ts,
      start_lat: j.start_lat,
      start_lon: j.start_lon,
      end_lat: j.end_lat,
      end_lon: j.end_lon,
      start_label: j.start_label,
      end_label: j.end_label,
      start_place_kind: j.start_place_kind,
      end_place_kind: j.end_place_kind,
      distance_m: j.distance_m,
      duration_s: j.duration_s,
      max_speed_mps: j.max_speed_mps,
      avg_speed_mps: j.avg_speed_mps,
      anomaly_count: j.anomaly_count,
      brake_count: j.brake_count ?? 0,
      accel_count: j.accel_count ?? 0,
      clip_count: matched.length,
      preview_clip_id: previewClipId,
      capture_keys_json: JSON.stringify(j.capture_keys),
    };
  }

  private buildSummaryRowsForDay(day: string): Array<Record<string, unknown>> {
    const rawRows = this.getAllDayRows(day);
    if (rawRows.length === 0) return [];
    const byCam = new Map<number | null, ClipRow[]>();
    for (const r of rawRows) {
      const camId = r.camera_id ?? null;
      const bucket = byCam.get(camId);
      if (bucket) bucket.push(r);
      else byCam.set(camId, [r]);
    }
    const out: Array<Record<string, unknown>> = [];
    for (const [camId, bucketRows] of byCam) {
      const detail = this.buildDayDetailFromRows(day, bucketRows);
      const capByKey = new Map(detail.captures.map((c) => [c.key_ts, c]));
      for (const j of detail.journeys) {
        out.push(this.toSummaryRow(day, camId, j, capByKey, detail.captures));
      }
    }
    return out;
  }

  refreshDayJourneySummaries(day: string): void {
    const rows = this.buildSummaryRowsForDay(day);
    const ins = this.db.sqlite.prepare(
      `INSERT INTO journey_summaries (
        day_key, camera_id, journey_idx, start_ts, end_ts,
        start_lat, start_lon, end_lat, end_lon,
        start_label, end_label, start_place_kind, end_place_kind,
        distance_m, duration_s, max_speed_mps, avg_speed_mps,
        anomaly_count, brake_count, accel_count, clip_count, preview_clip_id, capture_keys_json
      ) VALUES (
        @day_key, @camera_id, @journey_idx, @start_ts, @end_ts,
        @start_lat, @start_lon, @end_lat, @end_lon,
        @start_label, @end_label, @start_place_kind, @end_place_kind,
        @distance_m, @duration_s, @max_speed_mps, @avg_speed_mps,
        @anomaly_count, @brake_count, @accel_count, @clip_count, @preview_clip_id, @capture_keys_json
      )`,
    );
    const tx = this.db.sqlite.transaction(() => {
      this.db.sqlite.prepare('DELETE FROM journey_summaries WHERE day_key = ?').run(day);
      for (const r of rows) ins.run(r);
    });
    tx();
  }

  private ensureJourneySummariesPopulated(): void {
    const summaryCount = (this.db.sqlite.prepare('SELECT COUNT(*) AS n FROM journey_summaries').get() as { n: number }).n;
    if (summaryCount > 0) return;
    const gpxDays = this.db.sqlite
      .prepare(`SELECT DISTINCT ${SQL_DAY_EXPR} AS d FROM clip_index WHERE has_gpx = 1`)
      .all() as Array<{ d: string }>;
    for (const { d } of gpxDays) {
      if (d) this.refreshDayJourneySummaries(d);
    }
  }

  listJourneys(opts?: { cameraId?: number; q?: string; limit?: number }): {
    total: number;
    journeys: JourneyListItemDto[];
  } {
    this.ensureJourneySummariesPopulated();
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts?.cameraId) {
      where.push('camera_id = ?');
      params.push(opts.cameraId);
    }
    const needle = opts?.q?.trim();
    if (needle) {
      const like = `%${needle}%`;
      where.push("(day_key LIKE ? OR COALESCE(start_label, '') LIKE ? OR COALESCE(end_label, '') LIKE ?)");
      params.push(like, like, like);
    }
    const wSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const maxItems = Math.max(1, Math.min(300, opts?.limit ?? 100));
    const total = (this.db.sqlite.prepare(`SELECT COUNT(*) AS n FROM journey_summaries ${wSql}`).get(...params) as { n: number }).n;
    const rows = this.db.sqlite
      .prepare(`SELECT * FROM journey_summaries ${wSql} ORDER BY start_ts DESC LIMIT ?`)
      .all(...params, maxItems) as Array<{
      day_key: string;
      journey_idx: number;
      start_ts: number;
      end_ts: number;
      start_lat: number;
      start_lon: number;
      end_lat: number;
      end_lon: number;
      start_label: string | null;
      end_label: string | null;
      start_place_kind: JourneyListItemDto['start_place_kind'];
      end_place_kind: JourneyListItemDto['end_place_kind'];
      distance_m: number;
      duration_s: number;
      max_speed_mps: number;
      avg_speed_mps: number;
      anomaly_count: number;
      brake_count: number;
      accel_count: number;
      clip_count: number;
      preview_clip_id: number | null;
      capture_keys_json: string;
    }>;

    const journeys: JourneyListItemDto[] = rows.map((r) => ({
      index: r.journey_idx,
      day: r.day_key,
      start_ts: r.start_ts,
      end_ts: r.end_ts,
      start_lat: r.start_lat,
      start_lon: r.start_lon,
      end_lat: r.end_lat,
      end_lon: r.end_lon,
      start_label: r.start_label,
      end_label: r.end_label,
      start_place_kind: r.start_place_kind,
      end_place_kind: r.end_place_kind,
      distance_m: r.distance_m,
      duration_s: r.duration_s,
      max_speed_mps: r.max_speed_mps,
      avg_speed_mps: r.avg_speed_mps,
      anomaly_count: r.anomaly_count,
      brake_count: r.brake_count,
      accel_count: r.accel_count,
      clip_count: r.clip_count,
      preview_clip_id: r.preview_clip_id,
      capture_keys: JSON.parse(r.capture_keys_json) as number[],
    }));
    return { total, journeys };
  }

  listAllDayKeys(): string[] {
    const rows = this.db.sqlite
      .prepare(`SELECT DISTINCT ${SQL_DAY_EXPR} AS d FROM clip_index ORDER BY d DESC`)
      .all() as Array<{ d: string }>;
    return rows.map((r) => r.d).filter(Boolean);
  }

  private emitArchiveChanged(): void {
    const cnt = (this.db.sqlite.prepare('SELECT COUNT(*) AS n FROM clip_index').get() as { n: number }).n;
    this.hub.broadcast({ type: 'archive_changed', data: { clip_count: cnt } });
  }

  setClipsLocked(clipIds: readonly number[], locked: boolean): number {
    if (clipIds.length === 0) return 0;
    const res = this.db.sqlite
      .prepare('UPDATE clip_index SET locked = ? WHERE id IN (SELECT value FROM json_each(?))')
      .run(locked ? 1 : 0, JSON.stringify(clipIds.map(String)));
    if (res.changes > 0) this.emitArchiveChanged();
    return res.changes;
  }

  deleteClips(clipIds: readonly number[], force = false): { deleted: number; refused: number } {
    if (clipIds.length === 0) return { deleted: 0, refused: 0 };
    const rows = this.db.queryByJsonList<ClipRow>(
      'SELECT * FROM clip_index WHERE id IN (SELECT value FROM json_each(?))',
      clipIds.map(String),
    );
    const root = this.settings.get().recordings;
    const dirtyDays = new Set<string>();
    let deleted = 0;
    let refused = 0;
    for (const r of rows) {
      if ((r.locked || eventKindOf(r) === 'ro') && !force) {
        refused += 1;
        continue;
      }
      if (purgeClipArtifactsAndRows(this.db.sqlite, root, r.id, r.path)) {
        dirtyDays.add(dayKeyOf(r));
        deleted += 1;
      }
    }
    for (const d of dirtyDays) this.refreshDayJourneySummaries(d);
    if (deleted > 0) this.emitArchiveChanged();
    return { deleted, refused };
  }
}
