import fs from 'node:fs';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { isRoSource, parseViofoFilename, type ParsedFilename, type SyncScope } from '@viofosync/shared';
import { ArchiveService } from '../archive/archive.service.js';
import {
  CameraConnectionCoordinator,
  CameraUnreachableError,
} from '../cameras/coordinator.service.js';
import { SettingsService, type SettingsSnapshot } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';
import {
  detectGpsAnomalies,
  extractMp4GpsTrack,
  generateGpx,
  matchesExcludedGeofence,
} from '../gps/mp4-gps.js';
import { HubService } from '../hub/hub.service.js';
import { LogsService } from '../logs/logs.service.js';
import { NotifyService } from '../notify/notify.service.js';
import { FileRangeReader, NovatekService, type RemoteRecording } from '../novatek/novatek.service.js';
import { StorageService } from '../storage/storage.service.js';
import { QueueService, scopeMatchesClip } from './queue.service.js';

interface PendingQueueRow {
  id: number;
  filename: string;
  source_dir: string;
  remote_size: number | null;
  recorded_at: number | null;
  camera: string | null;
  event_type: string | null;
  requested_at: number | null;
  triage_attempts: number;
}

@Injectable()
export class SyncWorkerService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(DbService) private readonly db: DbService,
    @Inject(QueueService) private readonly queue: QueueService,
    @Inject(ArchiveService) private readonly archive: ArchiveService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(NovatekService) private readonly novatek: NovatekService,
    @Inject(CameraConnectionCoordinator) private readonly coordinator: CameraConnectionCoordinator,
    @Inject(HubService) private readonly hub: HubService,
    @Inject(LogsService) private readonly logs: LogsService,
    @Inject(NotifyService) private readonly notify: NotifyService,
  ) {}

  onModuleInit(): void {
    this.queue.reconcileOrphans();
    this.queue.emitQueueChanged();
    if (process.env.VIOFOSYNC_DISABLE_WORKERS === '1') return;
    this.scheduleNext(5_000);
    this.settings.subscribe((keys) => {
      if (keys.has('SYNC_INTERVAL') || keys.has('ENABLE_SCHEDULED_SYNC') || keys.has('ADDRESS')) {
        this.scheduleNext(1_000);
      }
    });
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  kick(): void {
    if (this.running) return;
    void this.runCycle();
  }

  getActiveScopes(): { scope: SyncScope | null; otherScope: SyncScope | null } {
    const source = this.hub.lastState.source;
    if (!source || this.hub.lastState.dashcam_online === false) {
      return { scope: null, otherScope: null };
    }
    const snap = this.settings.get();
    const activeScope = source === 'primary' ? snap.PRIMARY_SCOPE : snap.ALTERNATIVE_SCOPE;
    const otherAddr = source === 'primary' ? snap.ADDRESS_FALLBACK : snap.ADDRESS;
    const otherScope = otherAddr
      ? source === 'primary'
        ? snap.ALTERNATIVE_SCOPE
        : snap.PRIMARY_SCOPE
      : null;
    return { scope: activeScope, otherScope };
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    const snap = this.settings.get();
    if (!snap.ENABLE_SCHEDULED_SYNC || !snap.ADDRESS) return;
    this.hub.updateStatus({ next_cycle_at: Math.floor((Date.now() + delayMs) / 1000) });
    this.timer = setTimeout(() => {
      void this.runCycle();
    }, delayMs);
    this.timer.unref();
  }

  private isDiskCritical(snap: SettingsSnapshot): boolean {
    const usage = this.storage.getUsage();
    if (snap.DISK_CRITICAL_PCT > 0 && usage.used_pct !== null && usage.used_pct >= snap.DISK_CRITICAL_PCT) {
      this.hub.setSyncError({
        kind: 'disk_critical',
        message: `disk ${usage.used_pct}% full`,
        at: Math.floor(Date.now() / 1000),
      });
      void this.notify.notifyEvent('disk_critical', 'Disk Nearly Full', `Recordings storage is ${usage.used_pct}% full.`);
      return true;
    }
    return false;
  }

  private enqueueRemoteRecordings(recordings: readonly RemoteRecording[], now: number): number {
    const ins = this.db.sqlite.prepare(
      `INSERT OR IGNORE INTO download_queue
        (filename, source_dir, remote_size, recorded_at, camera, event_type, state, enqueued_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
    );
    let newestTs = 0;
    for (const r of recordings) {
      const parsed = parseViofoFilename(r.name);
      if (!parsed) continue;
      if (parsed.timestamp > newestTs) newestTs = parsed.timestamp;
      ins.run(r.name, r.filepath, r.sizeBytes, parsed.timestamp, parsed.camera, parsed.eventType, now);
    }
    this.queue.emitQueueChanged();
    return newestTs;
  }

  /**
   * Runs GPS triage once per GPS-bearing lens regardless of whether excluded
   * geofence locations are configured, so hard-braking anomalies always get
   * tagged and sibling channels get auto-prioritized.
   */
  private async triagePendingItem(
    address: string,
    item: PendingQueueRow,
    parsed: ParsedFilename,
    snap: SettingsSnapshot,
    now: number,
  ): Promise<{ skipped: boolean }> {
    try {
      const reader = this.novatek.createRemoteRangeReader(address, item.source_dir, snap.TIMEOUT * 1000);
      const pts = await extractMp4GpsTrack(reader, parsed.captureEpoch);
      this.db.sqlite
        .prepare('UPDATE download_queue SET triage_attempts = 1, triage_last_attempt_at = ? WHERE id = ?')
        .run(now, item.id);

      const excludedBy = matchesExcludedGeofence(pts, snap.LOCATIONS);
      if (excludedBy) {
        this.db.sqlite
          .prepare("UPDATE download_queue SET state = 'skipped', skip_reason = 'geofence' WHERE id = ?")
          .run(item.id);
        return { skipped: true };
      }

      const anomalies = detectGpsAnomalies(pts, { brakeThresholdG: snap.ANOMALY_BRAKE_G });
      this.db.sqlite.prepare('DELETE FROM clip_anomalies WHERE queue_id = ?').run(item.id);
      if (anomalies.length > 0) {
        const insA = this.db.sqlite.prepare(
          'INSERT INTO clip_anomalies (queue_id, ts, kind, peak_g, speed_mps, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?)',
        );
        for (const a of anomalies) {
          insA.run(item.id, a.ts, a.kind, a.peakG, a.speedMps, a.lat, a.lon);
        }
        this.db.sqlite
          .prepare('UPDATE download_queue SET priority = priority + 50 WHERE abs(recorded_at - ?) <= 3')
          .run(item.recorded_at ?? parsed.timestamp);
      }
    } catch {
      this.db.sqlite
        .prepare('UPDATE download_queue SET triage_attempts = triage_attempts + 1, triage_last_attempt_at = ? WHERE id = ?')
        .run(now, item.id);
    }
    return { skipped: false };
  }

  private async extractLocalGpx(dest: string, parsed: ParsedFilename, brakeThresholdG: number): Promise<number> {
    try {
      const fr = new FileRangeReader(dest);
      try {
        const pts = await extractMp4GpsTrack(fr, parsed.captureEpoch);
        if (pts.length > 0) {
          fs.writeFileSync(`${dest}.gpx`, generateGpx(pts));
          return detectGpsAnomalies(pts, { brakeThresholdG }).length;
        }
      } finally {
        fr.close();
      }
    } catch {
      // Non-fatal GPX extract
    }
    return 0;
  }

  private async maybeDeleteAfterDownload(
    address: string,
    item: PendingQueueRow,
    dest: string,
    ro: boolean,
    snap: SettingsSnapshot,
  ): Promise<void> {
    if (!snap.DELETE_AFTER_DOWNLOAD || (ro && !snap.DELETE_RO_AFTER_DOWNLOAD)) return;
    try {
      const deleted = await this.novatek.deleteRemoteVerified(address, item.source_dir, dest, {
        roAllowed: snap.DELETE_RO_AFTER_DOWNLOAD,
      });
      if (deleted) {
        this.db.sqlite.prepare("UPDATE download_queue SET state = 'gone' WHERE id = ?").run(item.id);
      }
    } catch (delErr) {
      this.logs.warn(
        'sync_worker',
        `Post-download camera delete skipped for ${item.filename}: ${delErr instanceof Error ? delErr.message : String(delErr)}`,
      );
    }
  }

  private async downloadAndFinalizeItem(
    address: string,
    item: PendingQueueRow,
    parsed: ParsedFilename | null,
    ro: boolean,
    snap: SettingsSnapshot,
    now: number,
  ): Promise<void> {
    const dest = this.queue.destPathFor(item.filename, item.recorded_at ?? now, ro);
    this.db.sqlite.prepare("UPDATE download_queue SET state = 'downloading', started_at = ? WHERE id = ?").run(now, item.id);
    this.hub.updateStatus({ active_file: item.filename });
    try {
      await this.novatek.downloadFile(address, item.source_dir, dest, {
        expectedSize: item.remote_size,
        timeoutMs: Math.max(15_000, snap.TIMEOUT * 1000),
        onProgress: (done, total) => {
          this.hub.broadcast({
            type: 'item_progress',
            data: { filename: item.filename, bytes_done: done, total_bytes: total, speed_bps: 0, eta_s: null },
          });
        },
      });
      this.db.sqlite
        .prepare("UPDATE download_queue SET state = 'done', finished_at = ?, last_error = NULL WHERE id = ?")
        .run(Math.floor(Date.now() / 1000), item.id);
      if (snap.GPS_EXTRACT && parsed?.isGpsLens) {
        const anomalies = await this.extractLocalGpx(dest, parsed, snap.ANOMALY_BRAKE_G);
        if (anomalies > 0) {
          void this.notify.notifyEvent(
            'anomaly_detected',
            'Hard Braking / Anomaly Detected',
            `Detected ${anomalies} GPS anomaly event(s) in ${item.filename}`,
          );
        }
      }
      if (ro) {
        void this.notify.notifyEvent('ro_synced', 'RO Event Clip Synced', `Downloaded ${item.filename}`);
      }
      await this.maybeDeleteAfterDownload(address, item, dest, ro, snap);
    } catch (err) {
      this.db.sqlite
        .prepare("UPDATE download_queue SET state = 'failed', attempts = attempts + 1, last_error = ? WHERE id = ?")
        .run(err instanceof Error ? err.message : String(err), item.id);
    }
  }

  private shouldSkipPendingItem(
    item: PendingQueueRow,
    ro: boolean,
    scope: SyncScope,
    recordState: number | null,
    newestTs: number,
  ): boolean {
    if (!item.requested_at && !scopeMatchesClip(scope, ro, item.event_type)) return true;
    return recordState !== 0 && Boolean(item.recorded_at) && newestTs - (item.recorded_at ?? 0) <= 3;
  }

  private async processPendingItems(
    address: string,
    source: 'primary' | 'alternative',
    newestTs: number,
    snap: SettingsSnapshot,
    now: number,
  ): Promise<void> {
    const recordState = await this.novatek.readRecordState(address);
    const triageOn = source === 'primary' ? snap.PRIMARY_GPS_TRIAGE : snap.ALTERNATIVE_GPS_TRIAGE;
    const scope = source === 'primary' ? snap.PRIMARY_SCOPE : snap.ALTERNATIVE_SCOPE;
    const pending = this.db.sqlite
      .prepare(
        `SELECT id, filename, source_dir, remote_size, recorded_at, camera, event_type, requested_at, triage_attempts
         FROM download_queue
         WHERE state = 'pending'
         ORDER BY priority DESC, recorded_at DESC`,
      )
      .all() as PendingQueueRow[];

    for (const item of pending) {
      if (this.stopped) break;
      const ro = isRoSource(item.source_dir);
      if (this.shouldSkipPendingItem(item, ro, scope, recordState, newestTs)) continue;

      const parsed = parseViofoFilename(item.filename);
      if (triageOn && parsed?.isGpsLens && item.triage_attempts === 0) {
        const res = await this.triagePendingItem(address, item, parsed, snap, now);
        if (res.skipped) {
          this.queue.emitQueueChanged();
          continue;
        }
      }

      await this.downloadAndFinalizeItem(address, item, parsed, ro, snap, now);
      this.queue.emitQueueChanged();
    }
  }

  private handleCycleError(err: unknown): void {
    if (err instanceof CameraUnreachableError) {
      this.hub.updateStatus({ dashcam_online: false, state: 'offline', phase: 'Dashcam unreachable' });
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    this.logs.warn('sync_worker', msg);
    // Preserve sticky auth_failure error (Phase 0 Fix 4)
    this.hub.setSyncError({ kind: null, message: msg, at: Math.floor(Date.now() / 1000) });
  }

  async runCycle(): Promise<void> {
    if (this.running || this.stopped) return;
    const snap = this.settings.get();
    const candidates = this.coordinator.orderCandidates(snap.ADDRESS, snap.ADDRESS_FALLBACK);
    if (candidates.length === 0) return;

    if (this.isDiskCritical(snap)) {
      this.scheduleNext(snap.SYNC_INTERVAL * 1000);
      return;
    }

    this.running = true;
    this.hub.updateStatus({ running: true, state: 'listing', phase: 'Connecting to dashcam' });
    try {
      const { address, result: recordings } = await this.coordinator.withFailover(candidates, (addr) =>
        this.novatek.listRecordings(addr, { useHtml: snap.HTML, timeoutMs: snap.TIMEOUT * 1000 }),
      );
      const source: 'primary' | 'alternative' = address === snap.ADDRESS ? 'primary' : 'alternative';
      this.hub.updateStatus({
        dashcam_online: true,
        dashcam_address: address,
        source,
        state: 'syncing',
        phase: `Found ${recordings.length} clips`,
      });
      this.hub.setSyncError(null);

      const now = Math.floor(Date.now() / 1000);
      const newestTs = this.enqueueRemoteRecordings(recordings, now);
      await this.processPendingItems(address, source, newestTs, snap, now);

      this.archive.scan();
      this.storage.sweepRetention({ protectIds: this.storage.exportProtectIds() });
      this.hub.updateStatus({ last_cycle_at: Math.floor(Date.now() / 1000), active_file: null, state: 'idle', phase: null });
    } catch (err) {
      this.handleCycleError(err);
    } finally {
      this.running = false;
      this.hub.updateStatus({ running: false, active_file: null });
      this.scheduleNext(snap.SYNC_INTERVAL * 1000);
    }
  }
}
