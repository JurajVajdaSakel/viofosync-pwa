import fs from 'node:fs';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { isRoSource, parseClipIds, type StorageUsageDto } from '@viofosync/shared';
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
  camera_id: number | null;
  day_key: string | null;
}

interface CameraRetentionPolicy {
  maxDays: number;
  quotaBytes: number;
}

@Injectable()
export class StorageService {
  private cachedPath = '';
  private cachedBytes = 0;
  private cachedAt = 0;
  private refreshing = false;

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(DbService) private readonly db: DbService,
  ) {}

  private isProtectedClip(clip: RetentionClipRow, protectIds: Set<number>, protectRo: boolean): boolean {
    if (clip.locked || protectIds.has(clip.id)) return true;
    return protectRo && (clip.event_type === 'ro' || isRoSource(clip.path));
  }

  private removeClipFilesAndIndex(clip: RetentionClipRow): boolean {
    return purgeClipArtifactsAndRows(this.db.sqlite, this.settings.get().recordings, clip.id, clip.path);
  }

  invalidateCache(): void {
    this.cachedAt = 0;
  }

  private refreshBytesAsync(rootDir: string): void {
    if (this.refreshing) return;
    this.refreshing = true;
    void this.walkBytesAsync(rootDir)
      .then((bytes) => {
        this.cachedPath = rootDir;
        this.cachedBytes = bytes;
        this.cachedAt = Date.now();
      })
      .finally(() => {
        this.refreshing = false;
      });
  }

  getCachedUsedBytes(rootDir: string): number {
    const now = Date.now();
    if (this.cachedPath === rootDir && now - this.cachedAt < CACHE_TTL_MS) {
      return this.cachedBytes;
    }
    const indexedSum = (
      this.db.sqlite.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS b FROM clip_index').get() as { b: number }
    ).b;
    if (this.cachedAt > 0 || indexedSum > 0) {
      this.refreshBytesAsync(rootDir);
      return this.cachedAt > 0 && this.cachedPath === rootDir ? this.cachedBytes : indexedSum;
    }
    const bytes = this.walkBytes(rootDir);
    this.cachedPath = rootDir;
    this.cachedBytes = bytes;
    this.cachedAt = now;
    return bytes;
  }

  private async walkBytesAsync(dir: string): Promise<number> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return 0;
    }
    const sizes = await Promise.all(
      entries.map(async (e) => {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) return this.walkBytesAsync(full);
        if (!e.isFile()) return 0;
        try {
          return (await fs.promises.stat(full)).size;
        } catch {
          return 0;
        }
      }),
    );
    return sizes.reduce((sum, n) => sum + n, 0);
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

  private loadCameraRetentionPolicies(): Map<number, CameraRetentionPolicy> {
    const map = new Map<number, CameraRetentionPolicy>();
    const rows = this.db.sqlite
      .prepare('SELECT id, retention_max_days, retention_quota_gb FROM cameras')
      .all() as Array<{ id: number; retention_max_days: number; retention_quota_gb: number }>;
    for (const r of rows) {
      if (r.retention_max_days > 0 || r.retention_quota_gb > 0) {
        map.set(r.id, {
          maxDays: r.retention_max_days || 0,
          quotaBytes: (r.retention_quota_gb || 0) * 1024 ** 3,
        });
      }
    }
    return map;
  }

  private loadCameraUsedBytes(): Map<number, number> {
    const map = new Map<number, number>();
    const rows = this.db.sqlite
      .prepare('SELECT camera_id, COALESCE(SUM(size_bytes), 0) AS b FROM clip_index WHERE camera_id IS NOT NULL GROUP BY camera_id')
      .all() as Array<{ camera_id: number; b: number }>;
    for (const r of rows) map.set(r.camera_id, r.b);
    return map;
  }

  private shouldEvictClip(
    clip: RetentionClipRow,
    cutoffSec: number,
    diskPct: number,
    curUsed: number,
    totalBytes: number,
    camUsedBytes: number,
    camQuotaBytes: number,
  ): boolean {
    if (cutoffSec > 0 && clip.timestamp < cutoffSec) return true;
    if (camQuotaBytes > 0 && camUsedBytes > camQuotaBytes) return true;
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
    camUsedBytes: number,
    camQuotaBytes: number,
    dryRun: boolean,
  ): number {
    if (this.isProtectedClip(c, protectIds, protectRo)) return 0;
    if (!this.shouldEvictClip(c, cutoffSec, diskPct, curUsed, totalBytes, camUsedBytes, camQuotaBytes)) return 0;
    return dryRun || this.removeClipFilesAndIndex(c) ? 1 : 0;
  }

  private evictOneClip(
    c: RetentionClipRow,
    ctx: {
      policies: ReadonlyMap<number, CameraRetentionPolicy>;
      globalMaxDays: number;
      nowSec: number;
      camUsed: Map<number, number>;
      protectIds: Set<number>;
      protectRo: boolean;
      diskPct: number;
      curUsed: number;
      totalBytes: number;
      dryRun: boolean;
    },
  ): number {
    const policy = c.camera_id !== null ? ctx.policies.get(c.camera_id) : undefined;
    const effMaxDays = policy && policy.maxDays > 0 ? policy.maxDays : ctx.globalMaxDays;
    const cutoffSec = effMaxDays > 0 ? ctx.nowSec - effMaxDays * 86400 : 0;
    const cUsed = c.camera_id !== null ? (ctx.camUsed.get(c.camera_id) ?? 0) : 0;
    const cQuota = policy?.quotaBytes ?? 0;
    return this.tryEvictCandidate(
      c, ctx.protectIds, ctx.protectRo, cutoffSec, ctx.diskPct, ctx.curUsed, ctx.totalBytes, cUsed, cQuota, ctx.dryRun,
    );
  }

  sweepRetention(opts?: { protectIds?: Set<number>; dryRun?: boolean }): number {
    const snap = this.settings.get();
    const globalMaxDays = snap.RETENTION_MAX_DAYS || 0;
    const diskPct = snap.RETENTION_DISK_PCT || 0;
    const policies = this.loadCameraRetentionPolicies();
    if (globalMaxDays <= 0 && diskPct <= 0 && policies.size === 0) return 0;

    const protectIds = opts?.protectIds ?? this.exportProtectIds();
    const candidates = this.db.sqlite
      .prepare('SELECT id, path, timestamp, event_type, size_bytes, locked, camera_id, day_key FROM clip_index ORDER BY timestamp ASC')
      .all() as RetentionClipRow[];

    const nowSec = Math.floor(Date.now() / 1000);
    const usage = this.getUsage();
    const camUsed = this.loadCameraUsedBytes();
    const affectedDays = new Set<string>();
    const dryRun = Boolean(opts?.dryRun);
    let curUsed = usage.used_bytes;
    let deleted = 0;

    for (const c of candidates) {
      const evicted = this.evictOneClip(c, {
        policies, globalMaxDays, nowSec, camUsed, protectIds,
        protectRo: snap.RETENTION_PROTECT_RO, diskPct, curUsed, totalBytes: usage.total_bytes, dryRun,
      });
      if (!evicted) continue;
      const freed = c.size_bytes ?? 0;
      curUsed = Math.max(0, curUsed - freed);
      if (c.camera_id !== null) camUsed.set(c.camera_id, Math.max(0, (camUsed.get(c.camera_id) ?? 0) - freed));
      if (c.day_key) affectedDays.add(c.day_key);
      deleted += 1;
    }

    if (!dryRun && affectedDays.size > 0) {
      this.db.sqlite
        .prepare('DELETE FROM journey_summaries WHERE day_key IN (SELECT value FROM json_each(?))')
        .run(JSON.stringify([...affectedDays]));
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
      .prepare('SELECT id, path, timestamp, event_type, size_bytes, locked, camera_id, day_key FROM clip_index WHERE timestamp < ? ORDER BY timestamp ASC')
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
