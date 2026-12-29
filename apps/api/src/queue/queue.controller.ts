import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SYNC_SCOPES, type SyncScope } from '@viofosync/shared';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { SettingsService } from '../config/settings.service.js';
import { HubService } from '../hub/hub.service.js';
import { NovatekService } from '../novatek/novatek.service.js';
import { CameraConnectionCoordinator } from '../cameras/coordinator.service.js';
import { DbService } from '../db/db.service.js';
import { QueueService } from './queue.service.js';
import { SyncWorkerService } from './sync-worker.service.js';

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

  @Get('queue')
  listQueue(
    @Query('page') page = '1',
    @Query('per_page') perPage = '100',
    @Query('search') search?: string,
  ) {
    const { scope, otherScope } = this.worker.getActiveScopes();
    return this.queue.listPage({
      page: Number(page),
      perPage: Number(perPage),
      search,
      scope,
      otherScope,
    });
  }

  @Get('queue/days')
  listDays(
    @Query('search') search?: string,
    @Query('driving') driving = 'true',
    @Query('parking') parking = 'true',
    @Query('ro') ro = 'true',
  ) {
    return {
      days: this.queue.listDays({
        search,
        driving: driving !== 'false',
        parking: parking !== 'false',
        ro: ro !== 'false',
      }),
    };
  }

  @Get('queue/day/:day')
  listDay(
    @Param('day') day: string,
    @Query('search') search?: string,
    @Query('driving') driving = 'true',
    @Query('parking') parking = 'true',
    @Query('ro') ro = 'true',
  ) {
    const { scope, otherScope } = this.worker.getActiveScopes();
    return {
      day,
      items: this.queue.listDayItems({
        day,
        search,
        driving: driving !== 'false',
        parking: parking !== 'false',
        ro: ro !== 'false',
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

  @Post('queue/delete-camera')
  @UseGuards(CsrfGuard)
  async deleteCamera(@Body() body: { filenames?: string[]; force?: boolean }) {
    const filenames = body?.filenames ?? [];
    if (filenames.length === 0) return { ok: true, deleted: 0, refused: [] };
    const snap = this.settings.get();
    const candidates = this.coordinator.orderCandidates(
      snap.ADDRESS,
      snap.ADDRESS_FALLBACK,
      this.hub.lastState.dashcam_online ? this.hub.lastState.dashcam_address : null,
    );
    if (candidates.length === 0) throw new BadRequestException('No camera ADDRESS configured');

    const rows = this.db.queryByJsonList<{ filename: string; source_dir: string; recorded_at: number | null; locked: number }>(
      'SELECT filename, source_dir, recorded_at, locked FROM download_queue WHERE filename IN (SELECT value FROM json_each(?))',
      filenames,
    );
    const refused: Array<{ filename: string; reason: string }> = [];
    let deleted = 0;

    for (const r of rows) {
      if (r.locked && !body.force) {
        refused.push({ filename: r.filename, reason: 'locked' });
        continue;
      }
      const isRo = r.source_dir.replace(/\\/g, '/').toUpperCase().includes('/RO/');
      const localPath = this.queue.destPathFor(r.filename, r.recorded_at ?? 0, isRo);
      try {
        await this.coordinator.withFailover(candidates, (addr) =>
          this.novatek.deleteRemoteVerified(addr, r.source_dir, localPath, {
            roAllowed: snap.DELETE_RO_AFTER_DOWNLOAD && Boolean(body.force),
          }),
        );
        this.db.sqlite.prepare("UPDATE download_queue SET state = 'gone' WHERE filename = ?").run(r.filename);
        deleted += 1;
      } catch (err) {
        if (err instanceof ForbiddenException) {
          refused.push({ filename: r.filename, reason: err.message });
        } else {
          refused.push({ filename: r.filename, reason: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    this.queue.emitQueueChanged();
    return { ok: true, deleted, refused };
  }
}
