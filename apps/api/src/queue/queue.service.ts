import fs from 'node:fs';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  groupingSubdir,
  isRoSource,
  parseViofoFilename,
  type QueueDaySummaryDto,
  type QueueItemDto,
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
};

interface QueueFilterOpts {
  search?: string;
  driving?: boolean;
  parking?: boolean;
  ro?: boolean;
  cameraId?: number;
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
  r: { filename: string; state: string; remote_size: number | null },
): void {
  const day = dayOfFilename(r.filename);
  const entry = byDay.get(day) ?? { day, total: 0, pending: 0, done: 0, failed: 0, skipped: 0, total_bytes: 0 };
  entry.total += 1;
  entry.total_bytes += r.remote_size ?? 0;
  if (r.state === 'pending' || r.state === 'downloading') entry.pending += 1;
  else if (r.state === 'done') entry.done += 1;
  else if (r.state === 'failed') entry.failed += 1;
  else if (r.state === 'skipped') entry.skipped += 1;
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
    scope?: SyncScope | null;
    otherScope?: SyncScope | null;
  }) {
    const page = Math.max(1, opts.page ?? 1);
    const perPage = Math.max(1, Math.min(500, opts.perPage ?? 100));
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (opts.search?.trim()) {
      clauses.push('filename LIKE ?');
      params.push(`%${opts.search.trim()}%`);
    }
    if (opts.cameraId) {
      clauses.push('camera_id = ?');
      params.push(opts.cameraId);
    }
    const driving = opts.driving !== false;
    const parking = opts.parking !== false;
    const ro = opts.ro !== false;
    if (!driving || !parking || !ro) {
      if (!driving && !parking && !ro) {
        clauses.push('1 = 0');
      } else {
        const isRoSql = "upper(replace(source_dir, '\\', '/')) LIKE '%/RO/%'";
        const notRoSql = "upper(replace(source_dir, '\\', '/')) NOT LIKE '%/RO/%'";
        const kindParts: string[] = [];
        if (ro) kindParts.push(`(${isRoSql})`);
        if (parking) kindParts.push(`(event_type = 'parking' AND ${notRoSql})`);
        if (driving) kindParts.push(`((event_type IS NULL OR event_type != 'parking') AND ${notRoSql})`);
        clauses.push(kindParts.length === 1 ? kindParts[0] : `(${kindParts.join(' OR ')})`);
      }
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = (this.db.sqlite.prepare(`SELECT COUNT(*) AS n FROM download_queue ${where}`).get(...params) as { n: number }).n;
    const rows = this.db.sqlite
      .prepare(
        `SELECT * FROM download_queue ${where}
         ORDER BY priority DESC, recorded_at DESC, id DESC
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

  listDays(opts: QueueFilterOpts): QueueDaySummaryDto[] {
    const rows = this.db.sqlite
      .prepare('SELECT filename, source_dir, event_type, state, remote_size, camera_id FROM download_queue')
      .all() as Array<{ filename: string; source_dir: string; event_type: string | null; state: string; remote_size: number | null; camera_id: number | null }>;
    const byDay = new Map<string, QueueDaySummaryDto>();
    for (const r of rows) {
      if (matchesQueueRowFilter(r, opts)) accumulateDaySummary(byDay, r);
    }
    return [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day));
  }

  listDayItems(opts: QueueFilterOpts & { day: string; scope?: SyncScope | null; otherScope?: SyncScope | null }): QueueItemDto[] {
    const rows = this.db.sqlite
      .prepare('SELECT * FROM download_queue ORDER BY priority DESC, recorded_at DESC, id DESC')
      .all() as QueueRow[];
    return rows
      .filter((r) => dayOfFilename(r.filename) === opts.day && matchesQueueRowFilter(r, opts))
      .map((r) => this.toDto(r, opts.scope, opts.otherScope));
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
      "UPDATE download_queue SET state = 'pending', requested_at = ?, priority = ?, skip_reason = NULL WHERE filename IN (SELECT value FROM json_each(?))",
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
