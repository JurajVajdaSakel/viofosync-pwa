import fs from 'node:fs';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  groupingSubdir,
  isRoSource,
  parseViofoFilename,
  type QueueDaySummaryDto,
  type QueueItemDto,
  type QueueSortMode,
  type QueueStateFilter,
  type QueueSummaryDto,
  type ScopePreviewDto,
  type SyncScope,
} from '@viofosync/shared';
import { SettingsService } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';
import { HubService } from '../hub/hub.service.js';

type QueueRow = Omit<QueueItemDto, 'manual' | 'locked' | 'is_ro' | 'held' | 'stranded'> & {
  manual: number;
  locked: number;
  camera_id?: number | null;
  started_at?: number | null;
  finished_at?: number | null;
};

interface QueueFilterOpts {
  search?: string;
  driving?: boolean;
  parking?: boolean;
  ro?: boolean;
  cameraId?: number;
}

const SQL_IS_RO = "upper(replace(source_dir, '\\', '/')) LIKE '%/RO/%'";
const SQL_NOT_RO = "upper(replace(source_dir, '\\', '/')) NOT LIKE '%/RO/%'";

const STATE_SQL_CLAUSES: Record<QueueStateFilter, string | null> = {
  actionable: "state IN ('downloading', 'failed', 'pending')",
  downloading: "state = 'downloading'",
  pending: "state = 'pending'",
  failed: "state = 'failed'",
  skipped: "state = 'skipped'",
  completed: "state IN ('done', 'gone')",
  all: null,
};

const STATE_FILTER_SETS: Record<Exclude<QueueStateFilter, 'all'>, ReadonlySet<string>> = {
  actionable: new Set(['downloading', 'failed', 'pending']),
  downloading: new Set(['downloading']),
  pending: new Set(['pending']),
  failed: new Set(['failed']),
  skipped: new Set(['skipped']),
  completed: new Set(['done', 'gone']),
};

function stateSqlClause(state: QueueStateFilter): string | null {
  return STATE_SQL_CLAUSES[state];
}

function matchesStateFilter(rowState: string, filter: QueueStateFilter): boolean {
  if (filter === 'all') return true;
  return STATE_FILTER_SETS[filter].has(rowState);
}

function heldSqlClause(scope?: SyncScope | null): string {
  if (!scope || scope === 'everything') return '1 = 0';
  if (scope === 'nothing') return "state = 'pending' AND requested_at IS NULL";
  if (scope === 'ro_only') return `state = 'pending' AND requested_at IS NULL AND ${SQL_NOT_RO}`;
  if (scope === 'no_parking') {
    return `state = 'pending' AND requested_at IS NULL AND event_type = 'parking' AND ${SQL_NOT_RO}`;
  }
  return '1 = 0';
}

function orderBySql(state: QueueStateFilter, sort: QueueSortMode): string {
  if (sort === 'newest') {
    return "CASE state WHEN 'downloading' THEN 0 ELSE 1 END ASC, recorded_at DESC, id DESC";
  }
  if (sort === 'largest') {
    return "CASE state WHEN 'downloading' THEN 0 ELSE 1 END ASC, COALESCE(remote_size, 0) DESC, recorded_at DESC, id DESC";
  }
  if (state === 'actionable') {
    return "CASE state WHEN 'downloading' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END ASC, priority DESC, recorded_at DESC, id DESC";
  }
  return "CASE state WHEN 'downloading' THEN 0 ELSE 1 END ASC, priority DESC, recorded_at DESC, id DESC";
}

function stateRank(state: string, filter: QueueStateFilter, sort: QueueSortMode): number {
  if (state === 'downloading') return 0;
  if (sort === 'order' && filter === 'actionable') {
    return state === 'failed' ? 1 : 2;
  }
  return 1;
}

function primarySortDiff(a: QueueItemDto, b: QueueItemDto, sort: QueueSortMode): number {
  if (sort === 'largest') return (b.remote_size ?? 0) - (a.remote_size ?? 0);
  if (sort === 'order') return b.priority - a.priority;
  return 0;
}

function compareQueueItems(
  a: QueueItemDto,
  b: QueueItemDto,
  state: QueueStateFilter,
  sort: QueueSortMode,
): number {
  const rankDiff = stateRank(a.state, state, sort) - stateRank(b.state, state, sort);
  if (rankDiff !== 0) return rankDiff;
  const primary = primarySortDiff(a, b, sort);
  if (primary !== 0) return primary;
  const recDiff = (b.recorded_at ?? 0) - (a.recorded_at ?? 0);
  return recDiff !== 0 ? recDiff : b.id - a.id;
}

function localMidnightEpochSec(): number {
  const now = new Date();
  return Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000);
}

function kindSqlClause(driving: boolean, parking: boolean, ro: boolean): string | null {
  if (driving && parking && ro) return null;
  if (!driving && !parking && !ro) return '1 = 0';
  const kindParts: string[] = [];
  if (ro) kindParts.push(`(${SQL_IS_RO})`);
  if (parking) kindParts.push(`(event_type = 'parking' AND ${SQL_NOT_RO})`);
  if (driving) kindParts.push(`((event_type IS NULL OR event_type != 'parking') AND ${SQL_NOT_RO})`);
  return kindParts.length === 1 ? kindParts[0] : `(${kindParts.join(' OR ')})`;
}

function buildWhereClause(
  opts: QueueFilterOpts & {
    state?: QueueStateFilter;
    heldOnly?: boolean;
    scope?: SyncScope | null;
  },
): { where: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const search = opts.search?.trim();
  if (search) {
    clauses.push('instr(lower(filename), lower(?)) > 0');
    params.push(search);
  }
  if (opts.cameraId) {
    clauses.push('camera_id = ?');
    params.push(opts.cameraId);
  }
  const kind = kindSqlClause(opts.driving !== false, opts.parking !== false, opts.ro !== false);
  if (kind) clauses.push(kind);
  const stateClause = opts.state ? stateSqlClause(opts.state) : null;
  if (stateClause) clauses.push(stateClause);
  if (opts.heldOnly) clauses.push(`(${heldSqlClause(opts.scope)})`);
  return {
    where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

interface SummaryAcc {
  downloading: number;
  pending: number;
  pendingBytes: number;
  held: number;
  failed: number;
  skipped: number;
  done: number;
  doneToday: number;
  gone: number;
}

function isRowHeld(
  row: { state: string; requested_at: number | null; source_dir: string; event_type: string | null },
  scope?: SyncScope | null,
): boolean {
  return (
    row.state === 'pending' &&
    !row.requested_at &&
    Boolean(scope) &&
    !scopeMatchesClip(scope!, isRoSource(row.source_dir), row.event_type)
  );
}

function accumulateSummaryRow(
  acc: SummaryAcc,
  r: QueueRow,
  scope: SyncScope | null | undefined,
  midnight: number,
): void {
  const bytes = r.remote_size ?? 0;
  if (r.state === 'downloading') {
    acc.downloading += 1;
    acc.pendingBytes += bytes;
  } else if (r.state === 'pending') {
    acc.pending += 1;
    acc.pendingBytes += bytes;
    if (isRowHeld(r, scope)) acc.held += 1;
  } else if (r.state === 'failed') {
    acc.failed += 1;
  } else if (r.state === 'skipped') {
    acc.skipped += 1;
  } else if (r.state === 'done' || r.state === 'gone') {
    if (r.state === 'done') acc.done += 1;
    else acc.gone += 1;
    if ((r.finished_at ?? 0) >= midnight) acc.doneToday += 1;
  }
}

function matchesQueueRowFilter(
  r: { filename: string; source_dir: string; event_type: string | null; camera_id?: number | null },
  opts: QueueFilterOpts,
): boolean {
  if (opts.cameraId && r.camera_id !== opts.cameraId) return false;
  const q = opts.search?.trim().toLowerCase() ?? '';
  if (q && !r.filename.toLowerCase().includes(q)) return false;
  const ro = isRoSource(r.source_dir);
  const isParking = r.event_type === 'parking';
  if (ro) return opts.ro !== false;
  return isParking ? opts.parking !== false : opts.driving !== false;
}

function accumulateDaySummary(
  byDay: Map<string, QueueDaySummaryDto>,
  r: { filename: string; source_dir: string; event_type: string | null; state: string; remote_size: number | null; requested_at: number | null },
  scope?: SyncScope | null,
): void {
  const day = dayOfFilename(r.filename);
  const entry = byDay.get(day) ?? {
    day,
    total: 0,
    downloading: 0,
    pending: 0,
    held: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    gone: 0,
    total_bytes: 0,
    pending_bytes: 0,
  };
  const bytes = r.remote_size ?? 0;
  entry.total += 1;
  entry.total_bytes += bytes;
  if (r.state === 'downloading') {
    entry.downloading += 1;
    entry.pending_bytes += bytes;
  } else if (r.state === 'pending') {
    entry.pending += 1;
    entry.pending_bytes += bytes;
    if (isRowHeld(r, scope)) entry.held += 1;
  } else if (r.state === 'done') {
    entry.done += 1;
  } else if (r.state === 'failed') {
    entry.failed += 1;
  } else if (r.state === 'skipped') {
    entry.skipped += 1;
  } else if (r.state === 'gone') {
    entry.gone += 1;
  }
  byDay.set(day, entry);
}

export function scopeMatchesClip(scope: SyncScope, isRo: boolean, eventType: string | null): boolean {
  if (scope === 'everything') return true;
  if (scope === 'nothing') return false;
  if (scope === 'ro_only') return isRo;
  if (scope === 'no_parking') return eventType !== 'parking';
  return true;
}

function dayOfFilename(filename: string): string {
  const p = parseViofoFilename(filename);
  return p ? p.dayKey : 'unknown';
}

@Injectable()
export class QueueService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(HubService) private readonly hub: HubService,
  ) {}

  reconcileOrphans(): number {
    const res = this.db.sqlite
      .prepare("UPDATE download_queue SET state = 'pending' WHERE state = 'downloading'")
      .run();
    return res.changes;
  }

  pendingSummary(): { pending_count: number; pending_bytes: number } {
    const row = this.db.sqlite
      .prepare(
        "SELECT COUNT(*) AS n, COALESCE(SUM(remote_size), 0) AS b FROM download_queue WHERE state = 'pending'",
      )
      .get() as { n: number; b: number };
    return { pending_count: row.n ?? 0, pending_bytes: row.b ?? 0 };
  }

  emitQueueChanged(): void {
    const summary = this.pendingSummary();
    this.hub.updateStatus(summary);
    this.hub.broadcast({ type: 'queue_changed', data: summary });
  }

  private toDto(r: QueueRow, scope?: SyncScope | null, otherScope?: SyncScope | null): QueueItemDto {
    const ro = isRoSource(r.source_dir);
    let held = false;
    let stranded = false;
    if (r.state === 'pending' && !r.requested_at && scope) {
      if (!scopeMatchesClip(scope, ro, r.event_type)) {
        held = true;
        if (!otherScope || !scopeMatchesClip(otherScope, ro, r.event_type)) {
          stranded = true;
        }
      }
    }
    return {
      id: r.id,
      filename: r.filename,
      source_dir: r.source_dir,
      remote_size: r.remote_size,
      recorded_at: r.recorded_at,
      camera: r.camera,
      event_type: r.event_type,
      state: r.state,
      priority: r.priority,
      attempts: r.attempts,
      last_error: r.last_error,
      enqueued_at: r.enqueued_at,
      manual: Boolean(r.manual),
      requested_at: r.requested_at,
      skip_reason: r.skip_reason,
      locked: Boolean(r.locked),
      remote_complete: r.remote_complete,
      is_ro: ro,
      camera_id: r.camera_id ?? null,
      held,
      stranded,
    };
  }

  listPage(opts: {
    page?: number;
    perPage?: number;
    search?: string;
    cameraId?: number;
    driving?: boolean;
    parking?: boolean;
    ro?: boolean;
    state?: QueueStateFilter;
    sort?: QueueSortMode;
    heldOnly?: boolean;
    scope?: SyncScope | null;
    otherScope?: SyncScope | null;
  }) {
    const rawPage = Number(opts.page);
    const rawPerPage = Number(opts.perPage);
    const page = Number.isFinite(rawPage) ? Math.max(1, Math.trunc(rawPage)) : 1;
    const perPage = Number.isFinite(rawPerPage) ? Math.max(1, Math.min(500, Math.trunc(rawPerPage))) : 100;
    const state = opts.state ?? 'all';
    const sort = opts.sort ?? 'order';
    const { where, params } = buildWhereClause({
      search: opts.search,
      cameraId: opts.cameraId,
      driving: opts.driving,
      parking: opts.parking,
      ro: opts.ro,
      state,
      heldOnly: opts.heldOnly,
      scope: opts.scope,
    });
    const total = (this.db.sqlite.prepare(`SELECT COUNT(*) AS n FROM download_queue ${where}`).get(...params) as { n: number }).n;
    const rows = this.db.sqlite
      .prepare(
        `SELECT * FROM download_queue ${where}
         ORDER BY ${orderBySql(state, sort)}
         LIMIT ? OFFSET ?`,
      )
      .all(...params, perPage, (page - 1) * perPage) as QueueRow[];
    return {
      page,
      per_page: perPage,
      total,
      items: rows.map((r) => this.toDto(r, opts.scope, opts.otherScope)),
    };
  }

  private resolveActiveItem(opts: {
    cameraId?: number;
    scope?: SyncScope | null;
    otherScope?: SyncScope | null;
    activeFilename?: string | null;
  }): QueueItemDto | null {
    const camSql = opts.cameraId ? ' AND camera_id = ?' : '';
    const camParams = opts.cameraId ? [opts.cameraId] : [];
    const downloadingRow = this.db.sqlite
      .prepare(`SELECT * FROM download_queue WHERE state = 'downloading'${camSql} ORDER BY started_at DESC, id DESC LIMIT 1`)
      .get(...camParams) as QueueRow | undefined;
    if (downloadingRow) return this.toDto(downloadingRow, opts.scope, opts.otherScope);
    if (!opts.activeFilename) return null;
    const namedRow = this.db.sqlite
      .prepare(`SELECT * FROM download_queue WHERE filename = ?${camSql} LIMIT 1`)
      .get(opts.activeFilename, ...camParams) as QueueRow | undefined;
    return namedRow ? this.toDto(namedRow, opts.scope, opts.otherScope) : null;
  }

  getSummary(
    opts: QueueFilterOpts & {
      scope?: SyncScope | null;
      otherScope?: SyncScope | null;
      activeFilename?: string | null;
    },
  ): QueueSummaryDto {
    const { where, params } = buildWhereClause({
      search: opts.search,
      cameraId: opts.cameraId,
      driving: opts.driving,
      parking: opts.parking,
      ro: opts.ro,
    });
    const rows = this.db.sqlite.prepare(`SELECT * FROM download_queue ${where}`).all(...params) as QueueRow[];
    const midnight = localMidnightEpochSec();
    const acc: SummaryAcc = {
      downloading: 0,
      pending: 0,
      pendingBytes: 0,
      held: 0,
      failed: 0,
      skipped: 0,
      done: 0,
      doneToday: 0,
      gone: 0,
    };
    for (const r of rows) {
      accumulateSummaryRow(acc, r, opts.scope, midnight);
    }
    return {
      total: rows.length,
      actionable: acc.downloading + acc.pending + acc.failed,
      downloading: acc.downloading,
      pending: acc.pending,
      pending_bytes: acc.pendingBytes,
      held: acc.held,
      failed: acc.failed,
      skipped: acc.skipped,
      done: acc.done,
      done_today: acc.doneToday,
      gone: acc.gone,
      completed: acc.done + acc.gone,
      active_item: this.resolveActiveItem(opts),
    };
  }

  listDays(opts: QueueFilterOpts & { scope?: SyncScope | null }): QueueDaySummaryDto[] {
    const rows = this.db.sqlite
      .prepare('SELECT filename, source_dir, event_type, state, remote_size, requested_at, camera_id FROM download_queue')
      .all() as Array<{ filename: string; source_dir: string; event_type: string | null; state: string; remote_size: number | null; requested_at: number | null; camera_id: number | null }>;
    const byDay = new Map<string, QueueDaySummaryDto>();
    for (const r of rows) {
      if (matchesQueueRowFilter(r, opts)) accumulateDaySummary(byDay, r, opts.scope);
    }
    return [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day));
  }

  listDayItems(
    opts: QueueFilterOpts & {
      day: string;
      state?: QueueStateFilter;
      sort?: QueueSortMode;
      heldOnly?: boolean;
      scope?: SyncScope | null;
      otherScope?: SyncScope | null;
    },
  ): QueueItemDto[] {
    const state = opts.state ?? 'all';
    const sort = opts.sort ?? 'order';
    const rows = this.db.sqlite
      .prepare('SELECT * FROM download_queue')
      .all() as QueueRow[];
    const items = rows
      .filter(
        (r) =>
          dayOfFilename(r.filename) === opts.day &&
          matchesQueueRowFilter(r, opts) &&
          matchesStateFilter(r.state, state),
      )
      .map((r) => this.toDto(r, opts.scope, opts.otherScope));
    const filtered = opts.heldOnly ? items.filter((item) => item.held) : items;
    return filtered.sort((a, b) => compareQueueItems(a, b, state, sort));
  }

  scopePreview(scope: SyncScope, otherScope?: SyncScope | null): ScopePreviewDto {
    const rows = this.db.sqlite
      .prepare("SELECT source_dir, event_type, requested_at FROM download_queue WHERE state = 'pending'")
      .all() as Array<{ source_dir: string; event_type: string | null; requested_at: number | null }>;
    let wouldDownload = 0;
    let wouldHold = 0;
    let wouldStrand = 0;
    for (const r of rows) {
      const ro = isRoSource(r.source_dir);
      if (r.requested_at || scopeMatchesClip(scope, ro, r.event_type)) {
        wouldDownload += 1;
      } else {
        wouldHold += 1;
        if (!otherScope || !scopeMatchesClip(otherScope, ro, r.event_type)) {
          wouldStrand += 1;
        }
      }
    }
    return {
      scope,
      would_download: wouldDownload,
      would_hold: wouldHold,
      would_strand: wouldStrand,
    };
  }

  private runBulkByFilenames(sql: string, filenames: readonly string[], extraArgs: unknown[] = []): number {
    if (filenames.length === 0) return 0;
    const res = this.db.sqlite.prepare(sql).run(...extraArgs, JSON.stringify(filenames));
    this.emitQueueChanged();
    return res.changes;
  }

  prioritize(filenames: readonly string[], position: 'top' | 'bottom'): number {
    const target = position === 'top'
      ? ((this.db.sqlite.prepare('SELECT COALESCE(MAX(priority), 0) AS p FROM download_queue').get() as { p: number }).p + 10)
      : ((this.db.sqlite.prepare('SELECT COALESCE(MIN(priority), 0) AS p FROM download_queue').get() as { p: number }).p - 10);
    return this.runBulkByFilenames(
      'UPDATE download_queue SET priority = ? WHERE filename IN (SELECT value FROM json_each(?))',
      filenames,
      [target],
    );
  }

  prioritizeRecent(hours: number): number {
    const cutoff = Math.floor(Date.now() / 1000) - hours * 3600;
    const maxP = (this.db.sqlite.prepare('SELECT COALESCE(MAX(priority), 0) AS p FROM download_queue').get() as { p: number }).p;
    const res = this.db.sqlite
      .prepare("UPDATE download_queue SET priority = ? WHERE state = 'pending' AND recorded_at >= ?")
      .run(maxP + 5, cutoff);
    this.emitQueueChanged();
    return res.changes;
  }

  downloadNext(filenames: readonly string[]): number {
    const now = Math.floor(Date.now() / 1000);
    const maxP = (this.db.sqlite.prepare('SELECT COALESCE(MAX(priority), 0) AS p FROM download_queue').get() as { p: number }).p;
    return this.runBulkByFilenames(
      "UPDATE download_queue SET state = 'pending', requested_at = ?, priority = ?, skip_reason = NULL WHERE state IN ('pending', 'failed', 'skipped') AND filename IN (SELECT value FROM json_each(?))",
      filenames,
      [now, maxP + 100],
    );
  }

  retry(filenames?: readonly string[]): number {
    if (filenames && filenames.length > 0) {
      return this.runBulkByFilenames(
        "UPDATE download_queue SET state = 'pending', attempts = 0, last_error = NULL WHERE state IN ('failed','skipped') AND filename IN (SELECT value FROM json_each(?))",
        filenames,
      );
    }
    const res = this.db.sqlite
      .prepare("UPDATE download_queue SET state = 'pending', attempts = 0, last_error = NULL WHERE state = 'failed'")
      .run();
    this.emitQueueChanged();
    return res.changes;
  }

  skip(filenames: readonly string[], reason = 'user'): number {
    return this.runBulkByFilenames(
      "UPDATE download_queue SET state = 'skipped', skip_reason = ? WHERE state IN ('pending','failed') AND filename IN (SELECT value FROM json_each(?))",
      filenames,
      [reason],
    );
  }

  unskip(filenames: readonly string[]): number {
    const now = Math.floor(Date.now() / 1000);
    return this.runBulkByFilenames(
      "UPDATE download_queue SET state = 'pending', skip_reason = NULL, geofence_released_at = ? WHERE state = 'skipped' AND filename IN (SELECT value FROM json_each(?))",
      filenames,
      [now],
    );
  }

  setLocked(filenames: readonly string[], locked: boolean): number {
    const v = locked ? 1 : 0;
    const ch1 = this.runBulkByFilenames(
      'UPDATE download_queue SET locked = ? WHERE filename IN (SELECT value FROM json_each(?))',
      filenames,
      [v],
    );
    if (filenames.length > 0) {
      this.db.sqlite
        .prepare('UPDATE clip_index SET locked = ? WHERE basename IN (SELECT value FROM json_each(?))')
        .run(v, JSON.stringify(filenames));
    }
    return ch1;
  }

  skipListedNames(filenames: readonly string[]): Set<string> {
    if (filenames.length === 0) return new Set();
    const rows = this.db.queryByJsonList<{ filename: string }>(
      "SELECT filename FROM download_queue WHERE state = 'skipped' AND filename IN (SELECT value FROM json_each(?))",
      filenames,
    );
    return new Set(rows.map((r) => r.filename));
  }

  destPathFor(filename: string, timestampSec: number, isRo: boolean): string {
    const snap = this.settings.get();
    const sub = groupingSubdir(timestampSec, snap.GROUPING, isRo);
    return path.join(snap.recordings, sub, filename);
  }

  hasLocalCopy(destPath: string, expectedSize?: number | null): boolean {
    if (!fs.existsSync(destPath)) return false;
    if (!expectedSize || expectedSize <= 0) return true;
    try {
      return fs.statSync(destPath).size === expectedSize;
    } catch {
      return false;
    }
  }
}
