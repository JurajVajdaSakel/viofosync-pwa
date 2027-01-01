import fs from 'node:fs';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { isRoSource, parseViofoFilename, type ParsedFilename, type SyncScope } from '@viofosync/shared';
import { ArchiveService } from '../archive/archive.service.js';
import { CamerasService } from '../cameras/cameras.service.js';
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
  camera_id: number | null;
}

interface SyncTarget {
  id: number | null;
  name: string;
  is_default: boolean;
  address_primary: string | null;
  address_fallback: string | null;
  primary_scope: SyncScope;
  alternative_scope: SyncScope;
  primary_gps_triage: boolean;
  alternative_gps_triage: boolean;
  delete_after_download: boolean;
  delete_ro_after_download: boolean;
}

@Injectable()
export class SyncWorkerService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private unsubSyncTrigger: (() => void) | null = null;
  private running = false;
  private stopped = false;
  private readonly lastVoltageAlertAt = new Map<string, number>();
  private readonly lastClockSyncByAddr = new Map<string, number>();
  private readonly deletingFilenames = new Map<string, number>();
  private activeDownload: {
    filename: string;
    controller: AbortController;
    cancelReason: 'deleted' | 'skipped' | null;
    settled: Promise<void>;
  } | null = null;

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
    @Optional() @Inject(CamerasService) private readonly cameras?: CamerasService,
  ) {}

  onModuleInit(): void {
    this.queue.reconcileOrphans();
    this.queue.emitQueueChanged();
    this.unsubSyncTrigger = this.hub.onSyncTrigger(() => this.kick());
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
    this.activeDownload?.controller.abort();
    if (this.unsubSyncTrigger) {
      this.unsubSyncTrigger();
      this.unsubSyncTrigger = null;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async cancelActiveDownloadIfMatching(
    filenames: readonly string[],
    reason: 'deleted' | 'skipped',
  ): Promise<boolean> {
    const active = this.activeDownload;
    if (!active || !filenames.includes(active.filename)) return false;
    active.cancelReason = reason;
    active.controller.abort(new Error(`Download cancelled (${reason})`));
    await active.settled;
    return true;
  }

  async beginCameraDelete(filenames: readonly string[]): Promise<boolean> {
    for (const f of filenames) {
      this.deletingFilenames.set(f, (this.deletingFilenames.get(f) ?? 0) + 1);
    }
    return this.cancelActiveDownloadIfMatching(filenames, 'deleted');
  }

  endCameraDelete(filenames: readonly string[]): void {
    for (const f of filenames) {
      const next = (this.deletingFilenames.get(f) ?? 0) - 1;
      if (next <= 0) this.deletingFilenames.delete(f);
      else this.deletingFilenames.set(f, next);
    }
  }

  private resolveSyncTargets(snap: SettingsSnapshot): SyncTarget[] {
    if (this.cameras) {
      const configured = this.cameras
        .list()
        .filter((v) => Boolean(v.address_primary?.trim() || v.address_fallback?.trim()))
        .map<SyncTarget>((v) => ({
          id: v.id,
          name: v.name,
          is_default: v.is_default,
          address_primary: v.address_primary,
          address_fallback: v.address_fallback,
          primary_scope: v.primary_scope,
          alternative_scope: v.alternative_scope,
          primary_gps_triage: v.primary_gps_triage,
          alternative_gps_triage: v.alternative_gps_triage,
          delete_after_download: v.delete_after_download,
          delete_ro_after_download: v.delete_ro_after_download,
        }));
      if (configured.length > 0) return configured;
    }
    if (!snap.ADDRESS?.trim() && !snap.ADDRESS_FALLBACK?.trim()) return [];
    return [
      {
        id: null,
        name: snap.INSTANCE_NAME || 'Default',
        is_default: true,
        address_primary: snap.ADDRESS,
        address_fallback: snap.ADDRESS_FALLBACK,
        primary_scope: snap.PRIMARY_SCOPE,
        alternative_scope: snap.ALTERNATIVE_SCOPE,
        primary_gps_triage: snap.PRIMARY_GPS_TRIAGE,
        alternative_gps_triage: snap.ALTERNATIVE_GPS_TRIAGE,
        delete_after_download: snap.DELETE_AFTER_DOWNLOAD,
        delete_ro_after_download: snap.DELETE_RO_AFTER_DOWNLOAD,
      },
    ];
  }

  private targetCameraClause(target: SyncTarget): { sql: string; params: unknown[] } {
    if (target.id === null) return { sql: '', params: [] };
    if (target.is_default) return { sql: ' AND (camera_id = ? OR camera_id IS NULL)', params: [target.id] };
    return { sql: ' AND camera_id = ?', params: [target.id] };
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
    if (!snap.ENABLE_SCHEDULED_SYNC || this.resolveSyncTargets(snap).length === 0) return;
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

  private enqueueRemoteRecordings(
    recordings: readonly RemoteRecording[],
    now: number,
    cameraId: number | null,
  ): number {
    const ins = this.db.sqlite.prepare(
      `INSERT OR IGNORE INTO download_queue
        (filename, source_dir, remote_size, recorded_at, camera, event_type, state, enqueued_at, camera_id)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    );
    const adopt = cameraId !== null
      ? this.db.sqlite.prepare('UPDATE download_queue SET camera_id = ? WHERE filename = ? AND camera_id IS NULL')
      : null;
    let newestTs = 0;
    for (const r of recordings) {
      const parsed = parseViofoFilename(r.name);
      if (!parsed) continue;
      if (parsed.timestamp > newestTs) newestTs = parsed.timestamp;
      ins.run(r.name, r.filepath, r.sizeBytes, parsed.timestamp, parsed.camera, parsed.eventType, now, cameraId);
      if (adopt) adopt.run(cameraId, r.name);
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
    target: SyncTarget,
    snap: SettingsSnapshot,
    now: number,
  ): Promise<{ skipped: boolean }> {
    const camClause = this.targetCameraClause(target);
    try {
      const reader = this.novatek.createRemoteRangeReader(address, item.source_dir, snap.TIMEOUT * 1000);
      const pts = await extractMp4GpsTrack(reader, parsed.timestamp, { concurrency: 2 });
      this.db.sqlite
        .prepare('UPDATE download_queue SET triage_attempts = 1, triage_last_attempt_at = ? WHERE id = ?')
        .run(now, item.id);

      if (item.requested_at === null) {
        const excludedBy = matchesExcludedGeofence(pts, snap.LOCATIONS);
        if (excludedBy) {
          this.db.sqlite
            .prepare(
              `UPDATE download_queue SET state = 'skipped', skip_reason = 'geofence'
               WHERE (id = ? AND state = 'pending') OR (state = 'pending' AND requested_at IS NULL AND recorded_at IS NOT NULL AND abs(recorded_at - ?) <= 3${camClause.sql})`,
            )
            .run(item.id, item.recorded_at ?? parsed.timestamp, ...camClause.params);
          return { skipped: true };
        }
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
          .prepare(`UPDATE download_queue SET priority = priority + 50 WHERE abs(recorded_at - ?) <= 3${camClause.sql}`)
          .run(item.recorded_at ?? parsed.timestamp, ...camClause.params);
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
        const pts = await extractMp4GpsTrack(fr, parsed.timestamp);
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
    target: SyncTarget,
  ): Promise<void> {
    if (!target.delete_after_download || (ro && !target.delete_ro_after_download)) return;
    try {
      const deleted = await this.novatek.deleteRemoteVerified(address, item.source_dir, dest, {
        roAllowed: target.delete_ro_after_download,
      });
      if (deleted) {
        this.db.sqlite.prepare("UPDATE download_queue SET state = 'gone' WHERE id = ?").run(item.id);
        const deletedBytes = item.remote_size && item.remote_size > 0 ? item.remote_size : 0;
        if (deletedBytes > 0) this.hub.adjustSdUsage(address, -deletedBytes);
      }
    } catch (delErr) {
      this.logs.warn(
        'sync_worker',
        `Post-download camera delete skipped for ${item.filename}: ${delErr instanceof Error ? delErr.message : String(delErr)}`,
      );
    }
  }

  private applyDownloadCancellation(id: number, reason: 'deleted' | 'skipped'): void {
    if (reason === 'deleted') {
      this.db.sqlite.prepare("UPDATE download_queue SET state = 'pending' WHERE id = ? AND state = 'downloading'").run(id);
      return;
    }
    this.db.sqlite
      .prepare("UPDATE download_queue SET state = 'skipped', skip_reason = 'user', last_error = NULL WHERE id = ? AND state = 'downloading'")
      .run(id);
  }

  private emitDownloadProgress(filename: string, done: number, total: number, startedAt: number): void {
    const elapsedS = Math.max(0.1, (Date.now() - startedAt) / 1000);
    const speedBps = Math.round(done / elapsedS);
    const etaS = total > done && speedBps > 0 ? Math.round((total - done) / speedBps) : total > 0 && done >= total ? 0 : null;
    this.hub.broadcast({
      type: 'item_progress',
      data: { filename, bytes_done: done, total_bytes: total, speed_bps: speedBps, eta_s: etaS },
    });
  }

  private async finalizeDownloadedItem(
    address: string,
    item: PendingQueueRow,
    dest: string,
    parsed: ParsedFilename | null,
    ro: boolean,
    target: SyncTarget,
    snap: SettingsSnapshot,
  ): Promise<void> {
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
    this.archive.indexSingleFile(dest, target.id);
    if (ro) {
      void this.notify.notifyEvent('ro_synced', 'RO Event Clip Synced', `Downloaded ${item.filename}`);
    }
    await this.maybeDeleteAfterDownload(address, item, dest, ro, target);
  }

  private async downloadAndFinalizeItem(
    address: string,
    item: PendingQueueRow,
    parsed: ParsedFilename | null,
    ro: boolean,
    target: SyncTarget,
    snap: SettingsSnapshot,
    now: number,
  ): Promise<void> {
    const dest = this.queue.destPathFor(item.filename, item.recorded_at ?? now, ro);
    const claim = this.db.sqlite
      .prepare("UPDATE download_queue SET state = 'downloading', started_at = ? WHERE id = ? AND state IN ('pending', 'failed')")
      .run(now, item.id);
    if (claim.changes === 0) return;

    let resolveSettled!: () => void;
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    const entry: NonNullable<SyncWorkerService['activeDownload']> = {
      filename: item.filename,
      controller: new AbortController(),
      cancelReason: null,
      settled,
    };
    this.activeDownload = entry;
    this.hub.updateStatus({ active_file: item.filename });
    this.queue.emitQueueChanged();
    const downloadStartedAt = Date.now();
    let lastProgressAt = 0;
    try {
      await this.novatek.downloadFile(address, item.source_dir, dest, {
        expectedSize: item.remote_size,
        timeoutMs: Math.max(15_000, snap.TIMEOUT * 1000),
        signal: entry.controller.signal,
        onProgress: (done, total) => {
          const nowMs = Date.now();
          if (nowMs - lastProgressAt < 250 && (total === 0 || done < total)) return;
          lastProgressAt = nowMs;
          this.emitDownloadProgress(item.filename, done, total, downloadStartedAt);
        },
      });
      if (entry.cancelReason) {
        try {
          fs.unlinkSync(dest);
        } catch {
          // Ignore
        }
        this.applyDownloadCancellation(item.id, entry.cancelReason);
        return;
      }
      await this.finalizeDownloadedItem(address, item, dest, parsed, ro, target, snap);
    } catch (err) {
      if (entry.cancelReason) {
        this.applyDownloadCancellation(item.id, entry.cancelReason);
      } else {
        this.db.sqlite
          .prepare("UPDATE download_queue SET state = 'failed', attempts = attempts + 1, last_attempt_at = ?, last_error = ? WHERE id = ?")
          .run(Math.floor(Date.now() / 1000), err instanceof Error ? err.message : String(err), item.id);
      }
    } finally {
      if (this.activeDownload === entry) this.activeDownload = null;
      if (this.hub.lastState.active_file === item.filename) this.hub.updateStatus({ active_file: null });
      resolveSettled();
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

  private queryRetryablePending(maxAttempts: number, retryCutoff: number, target: SyncTarget): PendingQueueRow[] {
    const camClause = this.targetCameraClause(target);
    return this.db.sqlite
      .prepare(
        `SELECT id, filename, source_dir, remote_size, recorded_at, camera, event_type, requested_at, triage_attempts, camera_id
         FROM download_queue
         WHERE (state = 'pending'
            OR (state = 'failed' AND attempts < ? AND (last_attempt_at IS NULL OR last_attempt_at <= ?)))${camClause.sql}
         ORDER BY priority DESC, recorded_at DESC`,
      )
      .all(maxAttempts, retryCutoff, ...camClause.params) as PendingQueueRow[];
  }

  private async runTriagePass(
    address: string,
    items: readonly PendingQueueRow[],
    scope: SyncScope,
    recordState: number | null,
    newestTs: number,
    target: SyncTarget,
    snap: SettingsSnapshot,
    now: number,
  ): Promise<void> {
    for (const item of items) {
      if (this.stopped) break;
      if (this.deletingFilenames.has(item.filename)) continue;
      const cur = this.db.sqlite
        .prepare('SELECT state FROM download_queue WHERE id = ?')
        .get(item.id) as { state: string } | undefined;
      if (!cur || cur.state !== 'pending') continue;
      const ro = isRoSource(item.source_dir);
      if (this.shouldSkipPendingItem(item, ro, scope, recordState, newestTs)) continue;
      const parsed = parseViofoFilename(item.filename);
      if (!parsed?.isGpsLens || item.triage_attempts !== 0) continue;
      const res = await this.triagePendingItem(address, item, parsed, target, snap, now);
      if (res.skipped) this.queue.emitQueueChanged();
    }
  }

  private async handleOnePendingDownload(
    address: string,
    item: PendingQueueRow,
    target: SyncTarget,
    snap: SettingsSnapshot,
    now: number,
  ): Promise<void> {
    const ro = isRoSource(item.source_dir);
    const dest = this.queue.destPathFor(item.filename, item.recorded_at ?? now, ro);
    if (this.queue.hasLocalCopy(dest, item.remote_size)) {
      this.db.sqlite
        .prepare("UPDATE download_queue SET state = 'done', finished_at = ?, last_error = NULL WHERE id = ?")
        .run(Math.floor(Date.now() / 1000), item.id);
      this.archive.indexSingleFile(dest, target.id);
      await this.maybeDeleteAfterDownload(address, item, dest, ro, target);
      this.queue.emitQueueChanged();
      return;
    }
    if (!this.storage.makeRoomFor(item.remote_size ?? 0, item.recorded_at ?? now)) {
      this.logs.warn('sync_worker', `Insufficient space to download ${item.filename}; leaving pending`);
      return;
    }
    await this.downloadAndFinalizeItem(address, item, parseViofoFilename(item.filename), ro, target, snap, now);
    this.queue.emitQueueChanged();
  }

  private async processPendingItems(
    address: string,
    source: 'primary' | 'alternative',
    newestTs: number,
    target: SyncTarget,
    snap: SettingsSnapshot,
    now: number,
    existingRecordState?: number | null,
  ): Promise<void> {
    const recordState = existingRecordState !== undefined ? existingRecordState : await this.novatek.readRecordState(address);
    const triageOn = source === 'primary' ? target.primary_gps_triage : target.alternative_gps_triage;
    const scope = source === 'primary' ? target.primary_scope : target.alternative_scope;
    const retryCutoff = now - 60;

    if (triageOn) {
      const candidates = this.queryRetryablePending(snap.MAX_DOWNLOAD_ATTEMPTS, retryCutoff, target);
      await this.runTriagePass(address, candidates, scope, recordState, newestTs, target, snap, now);
    }

    const processedIds = new Set<number>();
    while (!this.stopped && !this.isDiskCritical(snap)) {
      const dynamicRetryCutoff = Math.floor(Date.now() / 1000) - 60;
      const activeQueue = this.queryRetryablePending(snap.MAX_DOWNLOAD_ATTEMPTS, dynamicRetryCutoff, target);
      const next = activeQueue.find((item) => {
        if (processedIds.has(item.id)) return false;
        if (this.deletingFilenames.has(item.filename)) return false;
        const ro = isRoSource(item.source_dir);
        return !this.shouldSkipPendingItem(item, ro, scope, recordState, newestTs);
      });
      if (!next) break;
      processedIds.add(next.id);
      await this.handleOnePendingDownload(address, next, target, snap, now);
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

  private checkLowVoltageAlert(target: SyncTarget, voltageV: number | null | undefined, threshold: number): void {
    if (threshold <= 0 || voltageV === null || voltageV === undefined) return;
    const alertKey = target.id !== null ? `cam:${target.id}` : 'default';
    if (voltageV >= threshold + 0.3) {
      this.lastVoltageAlertAt.delete(alertKey);
      return;
    }
    if (voltageV > threshold) return;
    const nowMs = Date.now();
    if (nowMs - (this.lastVoltageAlertAt.get(alertKey) ?? 0) < 30 * 60_000) return;
    this.lastVoltageAlertAt.set(alertKey, nowMs);
    void this.notify.notifyEvent(
      'low_voltage',
      'Low Vehicle Battery Voltage',
      `${target.name} reported ${voltageV.toFixed(2)}V (alert threshold ${threshold.toFixed(2)}V).`,
    );
  }

  private async maybeRefreshTelemetry(
    address: string,
    target: SyncTarget,
    snap: SettingsSnapshot,
  ): Promise<{ ssd_free_space_bytes?: number | null } | null> {
    try {
      const info = await this.novatek.readInfo(address);
      this.hub.updateStatus({
        camera_voltage_v: info.voltage_v ?? null,
        camera_acc_connected: info.acc_connected ?? null,
        camera_ssd_free_bytes: info.ssd_free_space_bytes ?? null,
      });
      this.checkLowVoltageAlert(target, info.voltage_v, snap.LOW_VOLTAGE_ALERT_V);
      return info;
    } catch {
      // Non-fatal: telemetry queries must never fail a sync cycle
      return null;
    }
  }

  private async maybeAutoSyncClock(address: string, snap: SettingsSnapshot): Promise<void> {
    if (!snap.AUTO_SYNC_CAMERA_CLOCK) return;
    const nowMs = Date.now();
    const last = this.lastClockSyncByAddr.get(address) ?? 0;
    if (nowMs - last < 12 * 3_600_000) return;
    try {
      const gps = await this.novatek.readGps(address);
      if (gps.supported && gps.fix) return;
      const res = await this.novatek.syncClock(address);
      if (res.ok) {
        this.lastClockSyncByAddr.set(address, nowMs);
        this.logs.info('sync_worker', `Synced clock on ${address} to ${res.date} ${res.time}`);
      }
    } catch {
      // Non-fatal: clock sync must never break a sync cycle
    }
  }

  private async maybeSyncSsd(
    address: string,
    source: 'primary' | 'alternative',
    target: SyncTarget,
    snap: SettingsSnapshot,
    now: number,
  ): Promise<void> {
    const mode = snap.LISTING_MODE === 'html' ? 'paged' : snap.LISTING_MODE;
    try {
      await this.novatek.withStorageSource(address, 'ssd', async () => {
        const ssdRecordings = await this.novatek.listRecordings(address, {
          useHtml: false,
          mode,
          timeoutMs: snap.TIMEOUT * 1000,
        });
        if (ssdRecordings.length === 0) return;
        const newestSsdTs = this.enqueueRemoteRecordings(ssdRecordings, now, target.id);
        await this.processPendingItems(address, source, newestSsdTs, target, snap, now);
      });
    } catch (err) {
      this.logs.warn(
        'sync_worker',
        `SSD sync pass skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async prioritizeReachableCandidate(candidates: string[], timeoutMs: number): Promise<string[]> {
    if (candidates.length <= 1) return candidates;
    try {
      const { address, result } = await this.coordinator.withFailover(candidates, (addr) =>
        this.novatek.ping(addr, Math.min(3_000, timeoutMs)),
      );
      if (result.ok) {
        return this.coordinator.orderCandidates(candidates[0], candidates[1], address);
      }
    } catch {
      // Fall back to regular failover order if heartbeat cmd=3016 is unsupported or unreachable
    }
    return candidates;
  }

  private async maybeDisarmAutoPowerOff(address: string, autoPowerOff: number | null): Promise<void> {
    if (autoPowerOff === null || autoPowerOff === 0) return;
    try {
      if (await this.novatek.disarmAutoPowerOff(address)) {
        this.logs.info('sync_worker', 'Disarmed camera auto power-off (cmd=3007=0)');
      }
    } catch {
      // Non-fatal: continue sync cycle
    }
  }

  private hasRemainingEligibleWork(
    target: SyncTarget,
    scope: SyncScope,
    recordState: number | null,
    newestTs: number,
    maxAttempts: number,
  ): boolean {
    if (this.deletingFilenames.size > 0) return true;
    const camClause = this.targetCameraClause(target);
    const rows = this.db.sqlite
      .prepare(
        `SELECT id, filename, source_dir, remote_size, recorded_at, camera, event_type, requested_at, triage_attempts, camera_id, state, attempts
         FROM download_queue
         WHERE state IN ('downloading', 'pending', 'failed')${camClause.sql}`,
      )
      .all(...camClause.params) as Array<PendingQueueRow & { state: string; attempts: number }>;
    return rows.some((row) => {
      if (row.state === 'downloading') return true;
      if (row.state === 'failed') return row.attempts < maxAttempts;
      return !this.shouldSkipPendingItem(row, isRoSource(row.source_dir), scope, recordState, newestTs);
    });
  }

  private async maybePowerOffAfterSync(
    address: string,
    source: 'primary' | 'alternative',
    newestTs: number,
    recordState: number | null,
    target: SyncTarget,
    snap: SettingsSnapshot,
    prefix: string,
  ): Promise<boolean> {
    if (!snap.AUTO_POWER_OFF_AFTER_SYNC || source !== 'primary' || this.stopped || this.isDiskCritical(snap)) {
      return false;
    }
    if (this.hasRemainingEligibleWork(target, target.primary_scope, recordState, newestTs, snap.MAX_DOWNLOAD_ATTEMPTS)) {
      return false;
    }
    try {
      const res = await this.novatek.powerOffCamera(address);
      if (res.wifi_disabled) {
        this.logs.info('sync_worker', `${prefix}All eligible clips synced; ${res.message}`);
        return true;
      }
      this.logs.warn('sync_worker', `${prefix}Post-sync camera power-off incomplete: ${res.message}`);
      return false;
    } catch (err) {
      this.logs.warn(
        'sync_worker',
        `${prefix}Post-sync camera power-off failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  private async syncOneVehicle(
    target: SyncTarget,
    snap: SettingsSnapshot,
    multiVehicle: boolean,
  ): Promise<
    { reachable: true; address: string; source: 'primary' | 'alternative'; poweredOff: boolean } | { reachable: false }
  > {
    const rawCandidates = this.coordinator.orderCandidates(target.address_primary, target.address_fallback);
    if (rawCandidates.length === 0) return { reachable: false };
    const candidates = await this.prioritizeReachableCandidate(rawCandidates, snap.TIMEOUT * 1000);
    const prefix = multiVehicle ? `[${target.name}] ` : '';
    this.hub.updateStatus({ running: true, state: 'listing', phase: `${prefix}Connecting to dashcam` });
    try {
      const { address, result: recordings } = await this.coordinator.withFailover(candidates, (addr) =>
        this.novatek.listRecordings(addr, {
          useHtml: snap.HTML,
          mode: snap.LISTING_MODE,
          timeoutMs: snap.TIMEOUT * 1000,
        }),
      );
      const source: 'primary' | 'alternative' = address === target.address_primary ? 'primary' : 'alternative';
      const sdUsedBytes = recordings.reduce(
        (sum, r) => sum + (Number.isFinite(r.sizeBytes) && r.sizeBytes > 0 ? r.sizeBytes : 0),
        0,
      );
      this.hub.recordSdUsage(address, sdUsedBytes, recordings.length);
      this.hub.updateStatus({
        dashcam_online: true,
        dashcam_address: address,
        source,
        state: 'syncing',
        phase: `${prefix}Found ${recordings.length} clips`,
      });
      const now = Math.floor(Date.now() / 1000);
      const newestTs = this.enqueueRemoteRecordings(recordings, now, target.id);
      const { recordState, autoPowerOff } = await this.novatek.readSyncStatusFlags(address);
      await this.maybeDisarmAutoPowerOff(address, autoPowerOff);
      await this.processPendingItems(address, source, newestTs, target, snap, now, recordState);
      const info = await this.maybeRefreshTelemetry(address, target, snap);
      await this.maybeAutoSyncClock(address, snap);
      if (snap.SYNC_SSD_ENABLED && info?.ssd_free_space_bytes !== null && info?.ssd_free_space_bytes !== undefined) {
        await this.maybeSyncSsd(address, source, target, snap, now);
      }
      const poweredOff = await this.maybePowerOffAfterSync(address, source, newestTs, recordState, target, snap, prefix);
      return { reachable: true, address, source, poweredOff };
    } catch (err) {
      if (err instanceof CameraUnreachableError) {
        return { reachable: false };
      }
      throw err;
    }
  }

  private finalizeCycleResult(
    reachableCount: number,
    poweredOffCount: number,
    unreachableCount: number,
    lastReachable: { address: string; source: 'primary' | 'alternative' } | null,
  ): void {
    if (reachableCount > 0 && lastReachable) {
      this.hub.setSyncError(null);
      this.storage.sweepRetention({ protectIds: this.storage.exportProtectIds() });
      this.archive.scan();
      const allPoweredOff = poweredOffCount === reachableCount;
      this.hub.updateStatus({
        dashcam_online: !allPoweredOff,
        dashcam_address: lastReachable.address,
        source: lastReachable.source,
        last_cycle_at: Math.floor(Date.now() / 1000),
        active_file: null,
        state: 'idle',
        phase: allPoweredOff ? 'Camera Wi-Fi disabled (auto power-off armed)' : null,
      });
    } else if (unreachableCount > 0) {
      this.hub.updateStatus({ dashcam_online: false, state: 'offline', phase: 'Dashcam unreachable' });
    }
  }

  async runCycle(): Promise<void> {
    if (this.running || this.stopped) return;
    const snap = this.settings.get();
    const targets = this.resolveSyncTargets(snap);
    if (targets.length === 0) return;

    if (this.isDiskCritical(snap)) {
      this.scheduleNext(snap.SYNC_INTERVAL * 1000);
      return;
    }

    this.running = true;
    const multiVehicle = targets.length > 1;
    let reachableCount = 0;
    let poweredOffCount = 0;
    let unreachableCount = 0;
    let lastReachable: { address: string; source: 'primary' | 'alternative' } | null = null;
    try {
      for (const target of targets) {
        if (this.stopped || this.isDiskCritical(snap)) break;
        const res = await this.syncOneVehicle(target, snap, multiVehicle);
        if (res.reachable) {
          reachableCount += 1;
          if (res.poweredOff) poweredOffCount += 1;
          lastReachable = { address: res.address, source: res.source };
        } else {
          unreachableCount += 1;
        }
      }
      this.finalizeCycleResult(reachableCount, poweredOffCount, unreachableCount, lastReachable);
    } catch (err) {
      this.handleCycleError(err);
    } finally {
      this.running = false;
      this.hub.updateStatus({ running: false, active_file: null });
      this.scheduleNext(snap.SYNC_INTERVAL * 1000);
    }
  }
}
