import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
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
  QueueSortMode,
  QueueStateFilter,
  SyncScope,
} from '@viofosync/shared';
import { QUEUE_SORT_MODES, QUEUE_STATE_FILTERS, SYNC_SCOPES } from '@viofosync/shared';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { SettingsService } from '../config/settings.service.js';
import { HubService } from '../hub/hub.service.js';
import { NovatekService } from '../novatek/novatek.service.js';
import { CameraConnectionCoordinator } from '../cameras/coordinator.service.js';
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
  skip(@Body() body: { filenames?: string[] }) {
    return { ok: true, updated: this.queue.skip(body?.filenames ?? []) };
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

  private async deleteOneQueuedRow(
    r: { filename: string; source_dir: string; recorded_at: number | null; locked: number; camera_id: number | null },
    opts: { force: boolean; defaultDeleteRo: boolean; globalCandidates: string[]; vehicleMap: ReadonlyMap<number, CameraVehicleDto> },
  ): Promise<{ deleted: true } | { deleted: false; reason: string }> {
    if (r.locked && !opts.force) return { deleted: false, reason: 'locked' };
    const veh = r.camera_id ? opts.vehicleMap.get(r.camera_id) : undefined;
    const vehCandidates = veh ? this.coordinator.orderCandidates(veh.address_primary, veh.address_fallback) : [];
    const candidates = vehCandidates.length > 0 ? vehCandidates : opts.globalCandidates;
    if (candidates.length === 0) return { deleted: false, reason: 'no camera address configured' };

    const isRo = r.source_dir.replace(/\\/g, '/').toUpperCase().includes('/RO/');
    const localPath = this.queue.destPathFor(r.filename, r.recorded_at ?? 0, isRo);
    try {
      const { result: deletedOk } = await this.coordinator.withFailover(candidates, (addr) =>
        this.novatek.deleteRemoteVerified(addr, r.source_dir, localPath, {
          roAllowed: (veh ? veh.delete_ro_after_download : opts.defaultDeleteRo) && opts.force,
        }),
      );
      if (!deletedOk) return { deleted: false, reason: 'camera refused delete' };
      this.db.sqlite.prepare("UPDATE download_queue SET state = 'gone' WHERE filename = ?").run(r.filename);
      return { deleted: true };
    } catch (err) {
      if (err instanceof ForbiddenException) return { deleted: false, reason: err.message };
      return { deleted: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  @Post('queue/delete-camera')
  @UseGuards(CsrfGuard)
  async deleteCamera(@Body() body: { filenames?: string[]; force?: boolean }) {
    const filenames = body?.filenames ?? [];
    if (filenames.length === 0) return { ok: true, deleted: 0, refused: [] };
    const snap = this.settings.get();
    const globalCandidates = this.coordinator.orderCandidates(
      snap.ADDRESS,
      snap.ADDRESS_FALLBACK,
      this.hub.lastState.dashcam_online ? this.hub.lastState.dashcam_address : null,
    );
    const vehicleMap = new Map((this.cameras?.list() ?? []).map((v) => [v.id, v]));
    const rows = this.db.queryByJsonList<{ filename: string; source_dir: string; recorded_at: number | null; locked: number; camera_id: number | null }>(
      'SELECT filename, source_dir, recorded_at, locked, camera_id FROM download_queue WHERE filename IN (SELECT value FROM json_each(?))',
      filenames,
    );
    const refused: Array<{ filename: string; reason: string }> = [];
    let deleted = 0;

    for (const r of rows) {
      const res = await this.deleteOneQueuedRow(r, {
        force: Boolean(body.force),
        defaultDeleteRo: snap.DELETE_RO_AFTER_DOWNLOAD,
        globalCandidates,
        vehicleMap,
      });
      if (res.deleted) deleted += 1;
      else refused.push({ filename: r.filename, reason: res.reason });
    }
    this.queue.emitQueueChanged();
    return { ok: true, deleted, refused };
  }
}
