import fs from 'node:fs';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { parseClipIds, type StorageUsageDto } from '@viofosync/shared';
import { purgeClipArtifactsAndRows } from '../common/clip-cleanup.js';
import { SettingsService } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';

const CACHE_TTL_MS = 60_000;

interface RetentionClipRow {
  id: number;
  path: string;
  timestamp: number;
  event_type: string | null;
  size_bytes: number | null;
  locked: number;
}

@Injectable()
export class StorageService {
  private cachedPath = '';
  private cachedBytes = 0;
  private cachedAt = 0;

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(DbService) private readonly db: DbService,
  ) {}

  private isProtectedClip(clip: RetentionClipRow, protectIds: Set<number>, protectRo: boolean): boolean {
    if (clip.locked || protectIds.has(clip.id)) return true;
    return protectRo && (clip.event_type === 'ro' || clip.path.includes('/RO/'));
  }

  private removeClipFilesAndIndex(clip: RetentionClipRow): boolean {
    return purgeClipArtifactsAndRows(this.db.sqlite, this.settings.get().recordings, clip.id, clip.path);
  }

  invalidateCache(): void {
    this.cachedAt = 0;
  }

  getCachedUsedBytes(rootDir: string): number {
    const now = Date.now();
    if (this.cachedPath === rootDir && now - this.cachedAt < CACHE_TTL_MS) {
      return this.cachedBytes;
    }
    const bytes = this.walkBytes(rootDir);
    this.cachedPath = rootDir;
    this.cachedBytes = bytes;
    this.cachedAt = now;
    return bytes;
  }

  private walkBytes(dir: string): number {
    let total = 0;
    if (!fs.existsSync(dir)) return 0;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        total += this.walkBytes(full);
      } else if (e.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          // Ignore disappeared files
        }
      }
    }
    return total;
  }

  getUsage(): StorageUsageDto {
    const snap = this.settings.get();
    const quotaGb = snap.RECORDINGS_QUOTA_GB || 0;
    let usedBytes = 0;
    let totalBytes = 0;
    let mode: 'quota' | 'filesystem' = 'filesystem';

    if (quotaGb > 0) {
      mode = 'quota';
      usedBytes = this.getCachedUsedBytes(snap.recordings);
      totalBytes = quotaGb * 1024 ** 3;
    } else {
      try {
        const target = fs.existsSync(snap.recordings) ? snap.recordings : path.dirname(snap.recordings);
        const st = fs.statfsSync(target);
        totalBytes = Number(st.blocks) * Number(st.bsize);
        const freeBytes = Number(st.bavail) * Number(st.bsize);
        usedBytes = Math.max(0, totalBytes - freeBytes);
      } catch {
        usedBytes = 0;
        totalBytes = 0;
      }
    }

    return {
      mode,
      used_bytes: usedBytes,
      total_bytes: totalBytes,
      used_pct: totalBytes > 0 ? Math.round((1000 * usedBytes) / totalBytes) / 10 : null,
      threshold_pct: snap.RETENTION_DISK_PCT || null,
      max_days: snap.RETENTION_MAX_DAYS || null,
    };
  }

  /**
   * Collects clip_index IDs currently referenced by queued/running export jobs
   * so retention never evicts footage mid-render (Phase 0 Fix 3 invariant).
   */
  exportProtectIds(): Set<number> {
    const rows = this.db.sqlite
      .prepare("SELECT clip_ids FROM export_jobs WHERE state IN ('queued', 'running', 'paused')")
      .all() as Array<{ clip_ids: string }>;
    const protectedSet = new Set<number>();
    for (const r of rows) {
      for (const id of parseClipIds(r.clip_ids)) {
        protectedSet.add(id);
      }
    }
    return protectedSet;
  }

  private shouldEvictClip(
    clip: RetentionClipRow,
    cutoffSec: number,
    diskPct: number,
    curUsed: number,
    totalBytes: number,
  ): boolean {
    if (cutoffSec > 0 && clip.timestamp < cutoffSec) return true;
    return diskPct > 0 && totalBytes > 0 && (100 * curUsed) / totalBytes > diskPct;
  }

  private tryEvictCandidate(
    c: RetentionClipRow,
    protectIds: Set<number>,
    protectRo: boolean,
    cutoffSec: number,
    diskPct: number,
    curUsed: number,
    totalBytes: number,
    dryRun: boolean,
  ): number {
    if (this.isProtectedClip(c, protectIds, protectRo)) return 0;
    if (!this.shouldEvictClip(c, cutoffSec, diskPct, curUsed, totalBytes)) return 0;
    return dryRun || this.removeClipFilesAndIndex(c) ? 1 : 0;
  }

  sweepRetention(opts?: { protectIds?: Set<number>; dryRun?: boolean }): number {
    const snap = this.settings.get();
    const maxDays = snap.RETENTION_MAX_DAYS || 0;
    const diskPct = snap.RETENTION_DISK_PCT || 0;
    if (maxDays <= 0 && diskPct <= 0) return 0;

    const protectIds = opts?.protectIds ?? this.exportProtectIds();
    const candidates = this.db.sqlite
      .prepare('SELECT id, path, timestamp, event_type, size_bytes, locked FROM clip_index ORDER BY timestamp ASC')
      .all() as RetentionClipRow[];

    const cutoffSec = maxDays > 0 ? Math.floor(Date.now() / 1000) - maxDays * 86400 : 0;
    const usage = this.getUsage();
    let curUsed = usage.used_bytes;
    let deleted = 0;

    for (const c of candidates) {
      const evicted = this.tryEvictCandidate(
        c, protectIds, snap.RETENTION_PROTECT_RO, cutoffSec, diskPct, curUsed, usage.total_bytes, Boolean(opts?.dryRun),
      );
      if (!evicted) continue;
      curUsed = Math.max(0, curUsed - (c.size_bytes ?? 0));
      deleted += 1;
    }

    if (deleted > 0) this.invalidateCache();
    return deleted;
  }

  makeRoomFor(sizeBytes: number, beforeTs: number): boolean {
    const snap = this.settings.get();
    const diskPct = snap.RETENTION_DISK_PCT || 0;
    if (diskPct <= 0) return true;
    const usage = this.getUsage();
    if (usage.total_bytes <= 0) return true;
    let projectedBytes = usage.used_bytes + sizeBytes;
    if ((100 * projectedBytes) / usage.total_bytes <= diskPct) return true;

    const protectIds = this.exportProtectIds();
    const candidates = this.db.sqlite
      .prepare('SELECT id, path, timestamp, event_type, size_bytes, locked FROM clip_index WHERE timestamp < ? ORDER BY timestamp ASC')
      .all(beforeTs) as RetentionClipRow[];

    const toDelete: RetentionClipRow[] = [];
    for (const c of candidates) {
      if ((100 * projectedBytes) / usage.total_bytes <= diskPct) break;
      if (this.isProtectedClip(c, protectIds, snap.RETENTION_PROTECT_RO)) continue;
      toDelete.push(c);
      projectedBytes = Math.max(0, projectedBytes - (c.size_bytes ?? 0));
    }
    if ((100 * projectedBytes) / usage.total_bytes > diskPct) return false;

    for (const c of toDelete) {
      this.removeClipFilesAndIndex(c);
    }
    this.invalidateCache();
    return true;
  }
}
