import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type {
  CameraVehicleDto,
  QueueDeleteCameraRefusalCode,
  QueueDeleteCameraRefusalDto,
  QueueDeleteCameraRequestDto,
  QueueDeleteCameraResultDto,
  QueueSortMode,
  QueueStateFilter,
  SyncScope,
} from '@viofosync/shared';
import { isRoSource, QUEUE_SORT_MODES, QUEUE_STATE_FILTERS, SYNC_SCOPES } from '@viofosync/shared';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { SettingsService } from '../config/settings.service.js';
import { HubService } from '../hub/hub.service.js';
import { cameraPathBasename } from '../novatek/novatek-parsers.js';
import { CameraValidationError, DestructiveCommandError, NovatekService } from '../novatek/novatek.service.js';
import { CameraConnectionCoordinator, CameraUnreachableError } from '../cameras/coordinator.service.js';
import { CamerasService } from '../cameras/cameras.service.js';
import { DbService } from '../db/db.service.js';
import { QueueService } from './queue.service.js';
import { SyncWorkerService } from './sync-worker.service.js';

interface QueueQueryParams {
  page?: string;
  per_page?: string;
  search?: string;
  driving?: string;
  parking?: string;
  ro?: string;
  camera_id?: string;
  state?: string;
  sort?: string;
  held_only?: string;
}

@Controller('api')
@UseGuards(SessionGuard)
export class QueueController {
  constructor(
    @Inject(QueueService) private readonly queue: QueueService,
    @Inject(SyncWorkerService) private readonly worker: SyncWorkerService,
    @Inject(HubService) private readonly hub: HubService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(DbService) private readonly db: DbService,
    @Inject(NovatekService) private readonly novatek: NovatekService,
    @Inject(CameraConnectionCoordinator) private readonly coordinator: CameraConnectionCoordinator,
    @Optional() @Inject(CamerasService) private readonly cameras?: CamerasService,
  ) {}

  @Get('sync/status')
  syncStatus() {
    return this.hub.lastState;
  }

  @Post('sync/trigger')
  @UseGuards(CsrfGuard)
  triggerSync() {
    this.worker.kick();
    return { ok: true };
  }

  private parseCameraId(raw?: string): number | undefined {
    return raw && /^\d+$/.test(raw) ? Number(raw) : undefined;
  }

  private parseState(raw?: string): QueueStateFilter {
    if (raw && (QUEUE_STATE_FILTERS as readonly string[]).includes(raw)) {
      return raw as QueueStateFilter;
    }
    return 'all';
  }

  private parseSort(raw?: string): QueueSortMode {
    if (raw && (QUEUE_SORT_MODES as readonly string[]).includes(raw)) {
      return raw as QueueSortMode;
    }
    return 'order';
  }

  private parseFilterQuery(q: QueueQueryParams) {
    return {
      search: q.search,
      driving: q.driving !== 'false',
      parking: q.parking !== 'false',
      ro: q.ro !== 'false',
      cameraId: this.parseCameraId(q.camera_id),
      state: this.parseState(q.state),
      sort: this.parseSort(q.sort),
      heldOnly: q.held_only === 'true',
    };
  }

  @Get('queue')
  listQueue(@Query() q: QueueQueryParams) {
    const { scope, otherScope } = this.worker.getActiveScopes();
    return this.queue.listPage({
      page: Number(q.page ?? '1'),
      perPage: Number(q.per_page ?? '100'),
      ...this.parseFilterQuery(q),
      scope,
      otherScope,
    });
  }

  @Get('queue/summary')
  queueSummary(@Query() q: QueueQueryParams) {
    const { scope, otherScope } = this.worker.getActiveScopes();
    return this.queue.getSummary({
      ...this.parseFilterQuery(q),
      scope,
      otherScope,
      activeFilename: this.hub.lastState.active_file,
    });
  }

  @Get('queue/remote-thumb')
  async remoteThumb(@Query('filename') filename: string | undefined, @Res() reply: FastifyReply) {
    const clean = filename?.trim();
    if (!clean) throw new BadRequestException('filename is required');
    const row = this.db.sqlite
      .prepare('SELECT filename, source_dir, recorded_at, camera_id FROM download_queue WHERE filename = ?')
      .get(clean) as { filename: string; source_dir: string; recorded_at: number | null; camera_id: number | null } | undefined;
    if (!row) throw new NotFoundException('Queue item not found');

    const cacheDir = path.join(this.settings.recordingsDir, '.thumbs', 'remote');
    const digest = crypto.createHash('sha256').update(`${row.filename}:${row.source_dir}`).digest('hex');
    const cachePath = path.join(cacheDir, `${digest}.jpg`);
    if (fs.existsSync(cachePath)) {
      reply.header('Content-Type', 'image/jpeg');
      reply.header('Cache-Control', 'private, max-age=3600');
      return reply.send(fs.readFileSync(cachePath));
    }

    const snap = this.settings.get();
    const veh = row.camera_id ? this.cameras?.list().find((v) => v.id === row.camera_id) : undefined;
    const vehCandidates = veh ? this.coordinator.orderCandidates(veh.address_primary, veh.address_fallback) : [];
    const candidates =
      vehCandidates.length > 0
        ? vehCandidates
        : this.coordinator.orderCandidates(
            snap.ADDRESS,
            snap.ADDRESS_FALLBACK,
            this.hub.lastState.dashcam_online ? this.hub.lastState.dashcam_address : null,
          );
    if (candidates.length === 0) throw new NotFoundException('Remote thumbnail unavailable');

    let jpg: Buffer | null = null;
    try {
      const res = await this.coordinator.withFailover(candidates, (addr) =>
        this.novatek.fetchRemoteThumbnail(addr, row.source_dir),
      );
      jpg = res.result;
    } catch {
      jpg = null;
    }
    if (!jpg) throw new NotFoundException('Remote thumbnail unavailable');

    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      const partPath = `${cachePath}.part`;
      fs.writeFileSync(partPath, jpg);
      fs.renameSync(partPath, cachePath);
    } catch {
      // Non-fatal: still return the fetched JPEG
    }
    reply.header('Content-Type', 'image/jpeg');
    reply.header('Cache-Control', 'private, max-age=3600');
    return reply.send(jpg);
  }

  @Get('queue/days')
  listDays(@Query() q: QueueQueryParams) {
    const { scope } = this.worker.getActiveScopes();
    return { days: this.queue.listDays({ ...this.parseFilterQuery(q), scope }) };
  }

  @Get('queue/day/:day')
  listDay(@Param('day') day: string, @Query() q: QueueQueryParams) {
    const { scope, otherScope } = this.worker.getActiveScopes();
    return {
      day,
      items: this.queue.listDayItems({
        day,
        ...this.parseFilterQuery(q),
        scope,
        otherScope,
      }),
    };
  }

  @Get('queue/scope-preview')
  scopePreview(@Query('scope') scope: string, @Query('other_scope') otherScope?: string) {
    if (!SYNC_SCOPES.includes(scope as SyncScope)) {
      throw new BadRequestException('invalid scope');
    }
    const other = otherScope && SYNC_SCOPES.includes(otherScope as SyncScope) ? (otherScope as SyncScope) : null;
    return this.queue.scopePreview(scope as SyncScope, other);
  }

  @Post('queue/prioritize-recent')
  @UseGuards(CsrfGuard)
  prioritizeRecent(@Body() body: { hours?: number }) {
    const h = Number(body?.hours);
    if (!Number.isFinite(h) || h <= 0 || h > 168) {
      throw new BadRequestException('hours must be between 0 and 168');
    }
    const updated = this.queue.prioritizeRecent(h);
    this.worker.kick();
    return { ok: true, updated };
  }

  @Post('queue/prioritize')
  @UseGuards(CsrfGuard)
  prioritize(@Body() body: { filenames?: string[]; position?: 'top' | 'bottom' }) {
    if (body?.position !== 'top' && body?.position !== 'bottom') {
      throw new BadRequestException('position must be top or bottom');
    }
    const updated = this.queue.prioritize(body.filenames ?? [], body.position);
    this.worker.kick();
    return { ok: true, updated };
  }

  @Post('queue/download-next')
  @UseGuards(CsrfGuard)
  downloadNext(@Body() body: { filenames?: string[] }) {
    const updated = this.queue.downloadNext(body?.filenames ?? []);
    this.worker.kick();
    return { ok: true, updated };
  }

  @Post('queue/retry')
  @UseGuards(CsrfGuard)
  retry(@Body() body: { filenames?: string[] }) {
    const updated = this.queue.retry(body?.filenames);
    this.worker.kick();
    return { ok: true, updated };
  }

  @Post('queue/skip')
  @UseGuards(CsrfGuard)
  async skip(@Body() body: { filenames?: string[] }) {
    const filenames = body?.filenames ?? [];
    let updated = this.queue.skip(filenames);
    if (await this.worker.cancelActiveDownloadIfMatching(filenames, 'skipped')) {
      updated += 1;
      this.queue.emitQueueChanged();
    }
    return { ok: true, updated };
  }

  @Post('queue/unskip')
  @UseGuards(CsrfGuard)
  unskip(@Body() body: { filenames?: string[] }) {
    return { ok: true, updated: this.queue.unskip(body?.filenames ?? []) };
  }

  @Post('queue/lock')
  @UseGuards(CsrfGuard)
  lock(@Body() body: { filenames?: string[] }) {
    return { ok: true, updated: this.queue.setLocked(body?.filenames ?? [], true) };
  }

  @Post('queue/unlock')
  @UseGuards(CsrfGuard)
  unlock(@Body() body: { filenames?: string[] }) {
    return { ok: true, updated: this.queue.setLocked(body?.filenames ?? [], false) };
  }

  private isNonCameraDeleteRow(r: { filename: string; source_dir: string; manual: number }): boolean {
    if (r.manual === 1) return true;
    const normPath = (r.source_dir ?? '').trim().replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
    if (!normPath || normPath.toLowerCase().startsWith('/import/')) return true;
    return cameraPathBasename(r.source_dir) !== r.filename;
  }

  private resolveDeleteCandidates(
    cameraId: number | null,
    globalCandidates: string[],
    vehicleMap: ReadonlyMap<number, CameraVehicleDto>,
  ): string[] {
    const veh = cameraId ? vehicleMap.get(cameraId) : undefined;
    const vehCandidates = veh ? this.coordinator.orderCandidates(veh.address_primary, veh.address_fallback) : [];
    return vehCandidates.length > 0 ? vehCandidates : globalCandidates;
  }

  private checkDeleteProtection(
    r: { filename: string; source_dir: string; locked: number; state: string; manual: number },
    force: boolean,
  ): QueueDeleteCameraRefusalDto | null {
    if (r.state === 'gone') {
      return { filename: r.filename, code: 'already_gone', reason: 'already deleted from camera' };
    }
    if (this.isNonCameraDeleteRow(r)) {
      return { filename: r.filename, code: 'error', reason: 'not a camera recording (imported clip)' };
    }
    if (r.locked && !force) {
      return { filename: r.filename, code: 'locked', reason: 'locked clip' };
    }
    if (isRoSource(r.source_dir) && !force) {
      return { filename: r.filename, code: 'ro_protected', reason: 'RO event clip is protected' };
    }
    return null;
  }

  private prepareCameraDeleteRow(
    r: {
      filename: string;
      source_dir: string;
      recorded_at: number | null;
      remote_size: number | null;
      locked: number;
      state: string;
      manual: number;
      camera_id: number | null;
    },
    opts: {
      force: boolean;
      allowUnverified: boolean;
      globalCandidates: string[];
      vehicleMap: ReadonlyMap<number, CameraVehicleDto>;
    },
  ):
    | {
        ok: true;
        row: typeof r;
        localPath: string;
        useVerified: boolean;
        candidates: string[];
      }
    | { ok: false; refusal: QueueDeleteCameraRefusalDto } {
    const protectedRefusal = this.checkDeleteProtection(r, opts.force);
    if (protectedRefusal) return { ok: false, refusal: protectedRefusal };

    const candidates = this.resolveDeleteCandidates(r.camera_id, opts.globalCandidates, opts.vehicleMap);
    if (candidates.length === 0) {
      return { ok: false, refusal: { filename: r.filename, code: 'no_camera', reason: 'no camera address configured' } };
    }
    const localPath = this.queue.destPathFor(r.filename, r.recorded_at ?? 0, isRoSource(r.source_dir));
    // Never bypass size verification for a completed clip with a local copy.
    const useVerified = r.state === 'done' && fs.existsSync(localPath);
    if (!useVerified && !opts.allowUnverified) {
      return { ok: false, refusal: { filename: r.filename, code: 'not_downloaded', reason: 'not downloaded locally yet' } };
    }
    return { ok: true, row: r, localPath, useVerified, candidates };
  }

  private mapCameraDeleteError(err: unknown): { code: QueueDeleteCameraRefusalCode; reason: string } {
    if (err instanceof CameraUnreachableError) {
      return { code: 'camera_unreachable', reason: 'camera unreachable' };
    }
    if (err instanceof DestructiveCommandError) {
      return { code: 'ro_protected', reason: err.message };
    }
    if (err instanceof CameraValidationError) {
      if (/size mismatch/i.test(err.message)) {
        return { code: 'size_mismatch', reason: 'local and camera file sizes do not match' };
      }
      if (/local copy missing/i.test(err.message)) {
        return { code: 'not_downloaded', reason: 'not downloaded locally yet' };
      }
      return { code: 'error', reason: err.message };
    }
    return { code: 'error', reason: err instanceof Error ? err.message : String(err) };
  }

  private async deleteOnePreparedRow(
    entry: {
      row: { filename: string; source_dir: string; remote_size: number | null };
      localPath: string;
      useVerified: boolean;
      candidates: string[];
    },
    force: boolean,
  ): Promise<{ deleted: true; usedAddress: string } | { deleted: false; code: QueueDeleteCameraRefusalCode; reason: string }> {
    const { row, localPath, useVerified, candidates } = entry;
    try {
      const { address, result: deletedOk } = await this.coordinator.withFailover(candidates, (addr) =>
        useVerified
          ? this.novatek.deleteRemoteVerified(addr, row.source_dir, localPath, {
              roAllowed: force,
              expectedFilename: row.filename,
            })
          : this.novatek.deleteRemoteUnverified(addr, row.source_dir, {
              roAllowed: force,
              userConfirmed: true,
              expectedFilename: row.filename,
            }),
      );
      if (!deletedOk) {
        return { deleted: false, code: 'camera_refused', reason: 'camera refused delete' };
      }
      const sql = useVerified
        ? "UPDATE download_queue SET state = 'gone', last_error = NULL WHERE filename = ?"
        : "UPDATE download_queue SET state = 'gone', skip_reason = 'deleted_unverified', last_error = NULL WHERE filename = ?";
      this.db.sqlite.prepare(sql).run(row.filename);
      if (row.remote_size && row.remote_size > 0) {
        this.hub.adjustSdUsage(address, -row.remote_size);
      }
      return { deleted: true, usedAddress: address };
    } catch (err) {
      return { deleted: false, ...this.mapCameraDeleteError(err) };
    }
  }

  private async runPreparedCameraDeletes(
    eligible: Array<{
      row: { filename: string; source_dir: string; remote_size: number | null };
      localPath: string;
      useVerified: boolean;
      candidates: string[];
    }>,
    force: boolean,
  ): Promise<{
    deletedVerified: number;
    deletedUnverified: number;
    abortedActive: boolean;
    refused: QueueDeleteCameraRefusalDto[];
  }> {
    if (eligible.length === 0) {
      return { deletedVerified: 0, deletedUnverified: 0, abortedActive: false, refused: [] };
    }
    const eligibleFilenames = eligible.map((e) => e.row.filename);
    const abortedActive = await this.worker.beginCameraDelete(eligibleFilenames);
    const unreachableKeys = new Set<string>();
    const refused: QueueDeleteCameraRefusalDto[] = [];
    let deletedVerified = 0;
    let deletedUnverified = 0;
    try {
      for (const entry of eligible) {
        const candKey = entry.candidates.join('|');
        if (unreachableKeys.has(candKey)) {
          refused.push({ filename: entry.row.filename, code: 'camera_unreachable', reason: 'camera unreachable' });
          continue;
        }
        const res = await this.deleteOnePreparedRow(entry, force);
        if (!res.deleted) {
          if (res.code === 'camera_unreachable') unreachableKeys.add(candKey);
          refused.push({ filename: entry.row.filename, code: res.code, reason: res.reason });
        } else if (entry.useVerified) {
          deletedVerified += 1;
        } else {
          deletedUnverified += 1;
        }
      }
    } finally {
      this.worker.endCameraDelete(eligibleFilenames);
    }
    this.queue.emitQueueChanged();
    return { deletedVerified, deletedUnverified, abortedActive, refused };
  }

  @Post('queue/delete-camera')
  @UseGuards(CsrfGuard)
  async deleteCamera(@Body() body: Partial<QueueDeleteCameraRequestDto>): Promise<QueueDeleteCameraResultDto> {
    const filenames = [...new Set(body?.filenames ?? [])];
    if (filenames.length === 0) {
      return { ok: true, deleted: 0, deleted_verified: 0, deleted_unverified: 0, aborted_active: false, refused: [] };
    }
    const force = Boolean(body?.force);
    const allowUnverified = Boolean(body?.allow_unverified);
    const snap = this.settings.get();
    const globalCandidates = this.coordinator.orderCandidates(
      snap.ADDRESS,
      snap.ADDRESS_FALLBACK,
      this.hub.lastState.dashcam_online ? this.hub.lastState.dashcam_address : null,
    );
    const vehicleMap = new Map((this.cameras?.list() ?? []).map((v) => [v.id, v]));
    const rows = this.db.queryByJsonList<{
      filename: string;
      source_dir: string;
      recorded_at: number | null;
      remote_size: number | null;
      locked: number;
      state: string;
      manual: number;
      camera_id: number | null;
    }>(
      'SELECT filename, source_dir, recorded_at, remote_size, locked, state, manual, camera_id FROM download_queue WHERE filename IN (SELECT value FROM json_each(?))',
      filenames,
    );

    const refused: QueueDeleteCameraRefusalDto[] = [];
    const eligible: Array<{
      row: (typeof rows)[number];
      localPath: string;
      useVerified: boolean;
      candidates: string[];
    }> = [];
    for (const r of rows) {
      const prep = this.prepareCameraDeleteRow(r, { force, allowUnverified, globalCandidates, vehicleMap });
      if (prep.ok) eligible.push(prep);
      else refused.push(prep.refusal);
    }

    const run = await this.runPreparedCameraDeletes(eligible, force);
    return {
      ok: true,
      deleted: run.deletedVerified + run.deletedUnverified,
      deleted_verified: run.deletedVerified,
      deleted_unverified: run.deletedUnverified,
      aborted_active: run.abortedActive,
      refused: [...refused, ...run.refused],
    };
  }
}
