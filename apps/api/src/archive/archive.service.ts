import fs from 'node:fs';
import path from 'node:path';
import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { groupingSubdir, isRoSource, parseViofoFilename, type ArchiveSummaryDto } from '@viofosync/shared';
import { SettingsService } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';
import { HubService } from '../hub/hub.service.js';

const SKIP_DIRS = new Set(['.thumbs', '.filmstrips', '.exports', '.triage', '.proxies', '.waveforms', '.import-staging']);
const STAGING_DIRNAME = '.import-staging';

@Injectable()
export class ArchiveService implements OnModuleInit {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(HubService) private readonly hub: HubService,
  ) {}

  onModuleInit(): void {
    if (process.env.VIOFOSYNC_DISABLE_WORKERS === '1') return;
    setImmediate(() => {
      this.recoverStaging();
      this.scan();
    });
  }

  /**
   * Recovers completed Viofo MP4s left inside `.import-staging` after a crash
   * and removes orphaned `.part` uploads.
   */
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

  private indexFile(full: string, root: string, dir: string, nowSec: number, upsert: { run: (...args: unknown[]) => unknown }): string | null {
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
    upsert.run(full, parsed.basename, relDir === '' ? null : relDir, parsed.timestamp, parsed.camera, parsed.sequence, eventType, eventKind, sizeBytes, hasGpx, nowSec);
    return full;
  }

  scan(rootDir?: string): { indexed: number; pruned: number } {
    const root = rootDir ?? this.settings.get().recordings;
    if (!fs.existsSync(root)) return { indexed: 0, pruned: 0 };

    const seenPaths: string[] = [];
    const nowSec = Math.floor(Date.now() / 1000);
    const upsert = this.db.sqlite.prepare(
      `INSERT INTO clip_index (
        path, basename, group_name, timestamp, camera, sequence,
        event_type, event_kind, size_bytes, has_gpx, scanned_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        size_bytes = excluded.size_bytes,
        has_gpx = excluded.has_gpx,
        scanned_at = excluded.scanned_at`,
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
        const indexed = this.indexFile(path.join(dir, e.name), root, dir, nowSec, upsert);
        if (indexed) seenPaths.push(indexed);
      }
    };

    const tx = this.db.sqlite.transaction(() => walk(root));
    tx();

    const pruned = this.db.pruneClipIndexNotIn(seenPaths);
    this.hub.broadcast({ type: 'archive_changed', data: { clip_count: seenPaths.length } });
    return { indexed: seenPaths.length, pruned };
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
          COUNT(DISTINCT date(timestamp, 'unixepoch', 'localtime')) AS day_count,
          MAX(date(timestamp, 'unixepoch', 'localtime')) AS latest_day
         FROM clip_index`,
      )
      .get() as {
      clip_count: number;
      total_bytes: number;
      day_count: number;
      latest_day: string | null;
    };
    const anomalyRow = this.db.sqlite
      .prepare('SELECT COUNT(*) AS n FROM clip_anomalies')
      .get() as { n: number };
    return {
      clip_count: row.clip_count ?? 0,
      total_bytes: row.total_bytes ?? 0,
      day_count: row.day_count ?? 0,
      anomaly_count: anomalyRow.n ?? 0,
      latest_day: row.latest_day ?? null,
    };
  }

  listDays(): Array<{ day: string; clip_count: number; total_bytes: number }> {
    return this.db.sqlite
      .prepare(
        `SELECT
          date(timestamp, 'unixepoch', 'localtime') AS day,
          COUNT(*) AS clip_count,
          COALESCE(SUM(size_bytes), 0) AS total_bytes
         FROM clip_index
         GROUP BY day
         ORDER BY day DESC`,
      )
      .all() as Array<{ day: string; clip_count: number; total_bytes: number }>;
  }
}
