import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  GEOFENCE_RADIUS_MAX_M,
  GEOFENCE_RADIUS_MIN_M,
  estimateNominalSdCapacityBytes,
  type CameraInfoDto,
} from '@viofosync/shared';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import {
  CameraConnectionCoordinator,
  CameraUnreachableError,
} from '../cameras/coordinator.service.js';
import { SettingsService } from '../config/settings.service.js';
import { HubService } from '../hub/hub.service.js';
import {
  CameraValidationError,
  DestructiveCommandError,
  GeofenceNoFixError,
  NovatekService,
} from './novatek.service.js';

@Controller('api/camera')
@UseGuards(SessionGuard)
export class NovatekController {
  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(HubService) private readonly hub: HubService,
    @Inject(CameraConnectionCoordinator) private readonly coordinator: CameraConnectionCoordinator,
    @Inject(NovatekService) private readonly novatek: NovatekService,
  ) {}

  private candidates(): string[] {
    const snap = this.settings.get();
    const active = this.hub.lastState.dashcam_online ? this.hub.lastState.dashcam_address : null;
    const list = this.coordinator.orderCandidates(snap.ADDRESS, snap.ADDRESS_FALLBACK, active);
    if (list.length === 0) {
      throw new HttpException('No camera ADDRESS configured (set it in Settings).', HttpStatus.CONFLICT);
    }
    return list;
  }

  private refs(): Array<[number, number]> {
    return this.settings.get().LOCATIONS.map((p) => [p.lat, p.lon]);
  }

  private async run<T>(fn: (addr: string) => Promise<T>): Promise<T> {
    try {
      const { result } = await this.coordinator.withFailover(this.candidates(), fn);
      return result;
    } catch (err) {
      if (err instanceof GeofenceNoFixError) {
        throw new HttpException(err.message, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      if (err instanceof DestructiveCommandError) {
        throw new ForbiddenException(err.message);
      }
      if (err instanceof CameraValidationError) {
        throw new BadRequestException(err.message);
      }
      if (err instanceof CameraUnreachableError) {
        throw new HttpException(`Camera unreachable: ${err.message}`, HttpStatus.BAD_GATEWAY);
      }
      throw new HttpException(
        err instanceof Error ? err.message : String(err),
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private enrichSdCapacity(addr: string, info: CameraInfoDto): CameraInfoDto {
    const usage = this.hub.getSdUsage(addr);
    if (!usage) return info;
    if (info.free_space_bytes !== null && info.free_space_bytes >= 0) {
      const total = usage.usedBytes + info.free_space_bytes;
      return {
        ...info,
        sd_used_bytes: usage.usedBytes,
        sd_total_bytes: total,
        sd_nominal_bytes: estimateNominalSdCapacityBytes(total),
        sd_used_sampled_at: usage.sampledAt,
      };
    }
    return {
      ...info,
      sd_used_bytes: usage.usedBytes,
      sd_total_bytes: null,
      sd_nominal_bytes: null,
      sd_used_sampled_at: usage.sampledAt,
    };
  }

  @Get('overview')
  getOverview() {
    return this.run(async (addr) => {
      const ov = await this.novatek.readOverview(addr, this.refs());
      return { ...ov, info: this.enrichSdCapacity(addr, ov.info) };
    });
  }

  @Get('info')
  getInfo() {
    return this.run(async (addr) => this.enrichSdCapacity(addr, await this.novatek.readInfo(addr)));
  }

  @Get('settings')
  getSettings() {
    return this.run((addr) => this.novatek.readSettings(addr));
  }

  @Get('settings/catalog')
  getCatalog() {
    return this.run((addr) => this.novatek.writableCatalog(addr));
  }

  @Post('settings/:key')
  @UseGuards(CsrfGuard)
  setSetting(@Param('key') key: string, @Body() body: { value?: string | number }) {
    if (body?.value === undefined || body.value === null) {
      throw new BadRequestException('value is required');
    }
    return this.run((addr) => this.novatek.setSetting(addr, key, body.value!));
  }

  @Get('gps')
  getGps() {
    return this.run((addr) => this.novatek.readGps(addr, this.refs()));
  }

  @Get('geofence')
  getGeofence() {
    return this.run((addr) => this.novatek.readGeofence(addr, this.refs()));
  }

  @Post('geofence/:zone')
  @UseGuards(CsrfGuard)
  setGeofence(@Param('zone') zone: string, @Body() body: { enabled?: boolean }) {
    return this.run((addr) =>
      this.novatek.setGeofenceZone(addr, Number(zone), Boolean(body?.enabled), this.refs()),
    );
  }

  @Post('geofence/:zone/capture')
  @UseGuards(CsrfGuard)
  captureGeofence(@Param('zone') zone: string, @Body() body: { radius_m?: number }) {
    const r = Number(body?.radius_m);
    if (!Number.isInteger(r) || r < GEOFENCE_RADIUS_MIN_M || r > GEOFENCE_RADIUS_MAX_M) {
      throw new BadRequestException(`radius_m must be ${GEOFENCE_RADIUS_MIN_M}-${GEOFENCE_RADIUS_MAX_M}`);
    }
    return this.run((addr) => this.novatek.captureGeofenceZone(addr, Number(zone), r, this.refs()));
  }

  @Post('recording')
  @UseGuards(CsrfGuard)
  setRecording(@Body() body: { active?: boolean }) {
    if (typeof body?.active !== 'boolean') {
      throw new BadRequestException('active boolean is required');
    }
    return this.run((addr) => this.novatek.setRecording(addr, body.active!));
  }

  @Post('snapshot')
  @UseGuards(CsrfGuard)
  snapshot() {
    return this.run((addr) => this.novatek.triggerSnapshot(addr));
  }

  @Post('clock/sync')
  @UseGuards(CsrfGuard)
  syncClock() {
    return this.run((addr) => this.novatek.syncClock(addr));
  }

  @Post('power-off')
  @UseGuards(CsrfGuard)
  async powerOff() {
    const res = await this.run((addr) => this.novatek.powerOffCamera(addr));
    if (res.wifi_disabled) {
      this.hub.updateStatus({
        dashcam_online: false,
        state: 'idle',
        phase: 'Camera Wi-Fi disabled (auto power-off armed)',
      });
    }
    return res;
  }

  @Post('hdr-schedule')
  @UseGuards(CsrfGuard)
  setHdrSchedule(@Body() body: { start?: string; end?: string }) {
    if (!body?.start || !body?.end) {
      throw new BadRequestException('start and end times are required');
    }
    return this.run((addr) => this.novatek.setHdrSchedule(addr, body.start!, body.end!));
  }

  @Post('watermarks')
  @UseGuards(CsrfGuard)
  setWatermarks(@Body() body: { plate?: string; custom?: string }) {
    return this.run((addr) =>
      this.novatek.setWatermarks(addr, { plate: body?.plate, custom: body?.custom }),
    );
  }
}
