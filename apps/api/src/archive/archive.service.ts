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
const SQL_DAY_EXPR = "substr(COALESCE(group_name, date(timestamp, 'unixepoch', 'localtime')), 1, 10)";

interface ClipRow {
  id: number;
  path: string;
  basename: string;
  group_name: string | null;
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
  if (row.group_name && /^\d{4}-\d{2}-\d{2}/.test(row.group_name)) return row.group_name.slice(0, 10);
  const parsed = parseViofoFilename(row.basename);
  if (parsed) return parsed.dayKey;
  const d = new Date(row.timestamp * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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
  const enabled: string[] = [];
  if (driving) enabled.push("'normal'");
  if (parking) enabled.push("'parking'");
  if (ro) enabled.push("'ro'");
  return `event_type IN (${enabled.join(', ')})`;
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
    upsert.run(full, parsed.basename, relDir === '' ? null : relDir, parsed.timestamp, parsed.camera, parsed.sequence, eventType, eventKind, sizeBytes, hasGpx, nowSec, defaultCameraId);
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

  scan(rootDir?: string): { indexed: number; pruned: number } {
    const root = rootDir ?? this.settings.get().recordings;
    if (!fs.existsSync(root)) return { indexed: 0, pruned: 0 };

    const seenPaths: string[] = [];
    const nowSec = Math.floor(Date.now() / 1000);
    const defaultCameraId = this.cameras.getDefaultId();
    const upsert = this.db.sqlite.prepare(
      `INSERT INTO clip_index (
        path, basename, group_name, timestamp, camera, sequence,
        event_type, event_kind, size_bytes, has_gpx, scanned_at, camera_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        size_bytes = excluded.size_bytes,
        has_gpx = excluded.has_gpx,
        scanned_at = excluded.scanned_at,
        camera_id = COALESCE(clip_index.camera_id, excluded.camera_id)`,
    );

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
        if (!e.isFile() || !e.name.toLowerCase().endsWith('.mp4')) continue;
        const indexed = this.indexFile(path.join(dir, e.name), root, dir, nowSec, defaultCameraId, upsert);
        if (indexed) seenPaths.push(indexed);
      }
    };

    const tx = this.db.sqlite.transaction(() => walk(root));
    tx();

    const pruned = this.db.pruneClipIndexNotIn(seenPaths);
    this.examineUnindexedGpx();
    const ids = this.db.sqlite.prepare('SELECT id FROM clip_index').all() as Array<{ id: number }>;
    for (const row of ids) this.derive.enqueue(row.id, 1);

    this.hub.broadcast({ type: 'archive_changed', data: { clip_count: seenPaths.length } });
    return { indexed: seenPaths.length, pruned };
  }

  async extractGpsForArchive(force = false): Promise<{ scanned: number; extracted: number }> {
    const sql = force
      ? 'SELECT * FROM clip_index'
      : 'SELECT * FROM clip_index WHERE has_gpx = 0';
    const rows = this.db.sqlite.prepare(sql).all() as ClipRow[];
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
          extracted += 1;
        }
      } finally {
        fr.close();
      }
    }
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

  private accumulateDayCard(
    byDay: Map<string, ArchiveDayCardDto>,
    r: ClipRow,
    anomaliesMap: Map<number, ClipAnomalyDto[]>,
    remote: { pending: Map<string, number>; skipped: Map<string, number> },
  ): void {
    const day = dayKeyOf(r);
    const card = byDay.get(day) ?? {
      day, clip_count: 0, driving_count: 0, parking_count: 0, ro_count: 0,
      event_count: 0, anomaly_count: 0, gpx_count: 0, first_ts: null, last_ts: null,
      total_bytes: 0, remote_count: remote.pending.get(day) ?? 0,
      geofence_skipped_count: remote.skipped.get(day) ?? 0, completion_pct: 100,
    };
    const kind = eventKindOf(r);
    card.clip_count += 1;
    card.total_bytes += r.size_bytes ?? 0;
    card.gpx_count += r.has_gpx ? 1 : 0;
    card.anomaly_count += anomaliesMap.get(r.id)?.length ?? 0;
    if (kind === 'ro') card.ro_count += 1;
    else if (kind === 'parking') card.parking_count += 1;
    else card.driving_count += 1;
    if (kind === 'event') card.event_count += 1;
    card.first_ts = card.first_ts === null ? r.timestamp : Math.min(card.first_ts, r.timestamp);
    card.last_ts = card.last_ts === null ? r.timestamp : Math.max(card.last_ts, r.timestamp);
    byDay.set(day, card);
  }

  listDaysDetailed(filters: DayListFilters = {}): { total: number; page: number; per_page: number; days: ArchiveDayCardDto[] } {
    const { wSql, params } = this.buildDayFilterClause(filters);
    const rows = this.db.sqlite.prepare(`SELECT * FROM clip_index ${wSql}`).all(...params) as ClipRow[];
    const anomaliesMap = this.anomaliesByClipId(rows.map((r) => r.id));
    const remote = this.remoteCountsByDay();
    const byDay = new Map<string, ArchiveDayCardDto>();
    for (const r of rows) this.accumulateDayCard(byDay, r, anomaliesMap, remote);

    const cards = [...byDay.values()].map((c) => ({
      ...c,
      completion_pct: c.clip_count + c.remote_count > 0 ? Math.round((c.clip_count / (c.clip_count + c.remote_count)) * 100) : 100,
    }));
    const desc = (filters.sort ?? 'desc') !== 'asc';
    cards.sort((a, b) => (desc ? b.day.localeCompare(a.day) : a.day.localeCompare(b.day)));

    const page = Math.max(1, filters.page ?? 1);
    const perPage = Math.max(1, Math.min(100, filters.perPage ?? 50));
    const offset = (page - 1) * perPage;
    return { total: cards.length, page, per_page: perPage, days: cards.slice(offset, offset + perPage) };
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

    const captures = this.toCaptureGroups(rawRows);
    const points: GpsPoint[] = [];
    for (const r of rawRows) {
      if (!r.has_gpx || !isGpsCamera(r.camera)) continue;
      const parsed = parseViofoFilename(r.basename);
      points.push(...parseGpxFile(`${r.path}.gpx`, r.timestamp ?? parsed?.timestamp ?? null));
    }
    const anomalyTs = captures.flatMap((c) => c.anomalies.map((a) => a.ts));
    const { journeys, stops } = buildDayJourneysAndStops(
      points,
      day,
      captures.map((c) => ({ keyTs: c.key_ts, endTs: c.key_ts + c.duration_s })),
      anomalyTs,
      (lat, lon) => this.geocode.resolvePlaceInstant(lat, lon),
    );
    return { day, captures, journeys, stops };
  }

  listJourneys(opts?: { cameraId?: number; q?: string; limit?: number }): {
    total: number;
    journeys: JourneyListItemDto[];
  } {
    const where = opts?.cameraId ? 'has_gpx = 1 AND camera_id = ?' : 'has_gpx = 1';
    const dayRows = this.db.sqlite
      .prepare(`SELECT DISTINCT ${SQL_DAY_EXPR} AS d FROM clip_index WHERE ${where} ORDER BY d DESC`)
      .all(...(opts?.cameraId ? [opts.cameraId] : [])) as Array<{ d: string }>;

    const needle = opts?.q?.trim().toLowerCase() ?? '';
    const items: JourneyListItemDto[] = [];

    for (const { d } of dayRows) {
      if (!d) continue;
      const detail = this.getDayDetail(d, { cameraId: opts?.cameraId });
      const capByKey = new Map(detail.captures.map((c) => [c.key_ts, c]));

      for (const j of detail.journeys) {
        if (needle) {
          const hay = `${j.day} ${j.start_label ?? ''} ${j.end_label ?? ''}`.toLowerCase();
          if (!hay.includes(needle)) continue;
        }
        let matched = j.capture_keys
          .map((k) => capByKey.get(k))
          .filter((c): c is ArchiveCaptureGroupDto => Boolean(c));
        if (matched.length === 0) {
          matched = detail.captures.filter((c) => c.key_ts + c.duration_s >= j.start_ts && c.key_ts <= j.end_ts);
        }
        const firstCap = matched[0];
        const previewClipId = firstCap?.slots.front?.id ?? Object.values(firstCap?.slots ?? {})[0]?.id ?? null;
        const { points: _pts, ...rest } = j;
        items.push({
          ...rest,
          clip_count: matched.length,
          preview_clip_id: previewClipId,
        });
      }
    }

    items.sort((a, b) => b.start_ts - a.start_ts);
    const maxItems = Math.max(1, Math.min(300, opts?.limit ?? 100));
    return { total: items.length, journeys: items.slice(0, maxItems) };
  }

  listAllDayKeys(): string[] {
    const rows = this.db.sqlite
      .prepare(`SELECT DISTINCT ${SQL_DAY_EXPR} AS d FROM clip_index ORDER BY d DESC`)
      .all() as Array<{ d: string }>;
    return rows.map((r) => r.d).filter(Boolean);
  }

  setClipsLocked(clipIds: readonly number[], locked: boolean): number {
    if (clipIds.length === 0) return 0;
    const res = this.db.sqlite
      .prepare('UPDATE clip_index SET locked = ? WHERE id IN (SELECT value FROM json_each(?))')
      .run(locked ? 1 : 0, JSON.stringify(clipIds.map(String)));
    return res.changes;
  }

  deleteClips(clipIds: readonly number[], force = false): { deleted: number; refused: number } {
    if (clipIds.length === 0) return { deleted: 0, refused: 0 };
    const rows = this.db.queryByJsonList<ClipRow>(
      'SELECT * FROM clip_index WHERE id IN (SELECT value FROM json_each(?))',
      clipIds.map(String),
    );
    const root = this.settings.get().recordings;
    let deleted = 0;
    let refused = 0;
    for (const r of rows) {
      if ((r.locked || eventKindOf(r) === 'ro') && !force) {
        refused += 1;
        continue;
      }
      if (purgeClipArtifactsAndRows(this.db.sqlite, root, r.id, r.path)) {
        deleted += 1;
      }
    }
    return { deleted, refused };
  }
}
