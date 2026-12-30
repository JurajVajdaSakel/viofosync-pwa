import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { validateNewPassword, type ProbeResultDto, type SetupStatusDto } from '@viofosync/shared';
import { AuthService } from '../auth/auth.service.js';
import { SettingsService } from '../config/settings.service.js';
import { probeTcpAddress } from '../config/settings.controller.js';

interface SetupBody {
  address?: string;
  password?: string;
  confirm?: string;
  scope?: string;
  retention_days?: string | number;
  retention_disk_pct?: string | number;
  quota_gb?: string | number;
  units?: string;
  geocode?: boolean | string | null;
  home_lat?: string | number;
  home_lon?: string | number;
  home_radius?: string | number;
}

function validateSetupPasswords(body: SetupBody): string {
  const password = String(body?.password ?? '');
  const confirm = String(body?.confirm ?? '');
  if (password !== confirm) throw new BadRequestException('passwords do not match');
  try {
    validateNewPassword(password);
  } catch (err) {
    throw new BadRequestException(err instanceof Error ? err.message : String(err));
  }
  return password;
}

function parseSetupHomeLocation(body: SetupBody): Array<Record<string, unknown>> | null {
  const latStr = String(body.home_lat ?? '').trim();
  const lonStr = String(body.home_lon ?? '').trim();
  if (!latStr || !lonStr) return null;
  const lat = Number(latStr);
  const lon = Number(lonStr);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new BadRequestException('home location is not a valid coordinate');
  }
  return [{
    name: 'Home',
    lat,
    lon,
    radius_m: Number(body.home_radius ?? 30),
    exclude_recordings: false,
    is_home: true,
  }];
}

function buildSetupPatch(body: SetupBody, criticalPct: number): Record<string, unknown> {
  const retentionDiskPct = Number(body.retention_disk_pct ?? 0);
  if (criticalPct !== 0 && retentionDiskPct > criticalPct) {
    throw new BadRequestException(`Disk limit must be ${criticalPct}% or lower.`);
  }
  const geocode =
    body.geocode !== undefined && body.geocode !== null && body.geocode !== false && body.geocode !== 'false';
  const patch: Record<string, unknown> = {
    PRIMARY_SCOPE: body.scope || 'everything',
    PRIMARY_GPS_TRIAGE: true,
    RETENTION_MAX_DAYS: Number(body.retention_days ?? 0),
    RETENTION_DISK_PCT: retentionDiskPct,
    RECORDINGS_QUOTA_GB: Number(body.quota_gb ?? 0),
    DISTANCE_UNITS: body.units || 'km',
    GEOCODE_ENABLED: geocode,
  };
  if (body.address?.trim()) patch.ADDRESS = body.address.trim();
  const home = parseSetupHomeLocation(body);
  if (home) patch.LOCATIONS = home;
  return patch;
}

@Controller()
export class SetupController {
  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  private requireUnconfigured(): void {
    if (!this.settings.get().is_unconfigured) {
      throw new NotFoundException('already configured');
    }
  }

  @Get('api/setup/status')
  status(): SetupStatusDto {
    const snap = this.settings.get();
    return {
      unconfigured: snap.is_unconfigured,
      theme: snap.THEME,
      instance_name: snap.INSTANCE_NAME,
      geocode_enabled: snap.GEOCODE_ENABLED,
    };
  }

  @Post('api/setup/test-dashcam')
  testDashcam(@Body() body: { address?: string }): Promise<ProbeResultDto> {
    this.requireUnconfigured();
    return probeTcpAddress(body?.address ?? '');
  }

  @Post('setup')
  setupSubmit(
    @Body() body: SetupBody,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    this.requireUnconfigured();
    const password = validateSetupPasswords(body);
    const patch = buildSetupPatch(body, this.settings.get().DISK_CRITICAL_PCT);
    try {
      this.settings.update(patch, 'setup-wizard');
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
    this.settings.setPassword(password, 'setup-wizard');
    const token = this.auth.issueSessionCookie(reply, false, req);
    return { ok: true, csrf: this.auth.issueCsrf(token) };
  }
}
