import { BadRequestException, Controller, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/auth.guards.js';
import { DashboardService } from './dashboard.service.js';

@Controller('api/dashboard')
@UseGuards(SessionGuard)
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly dashboard: DashboardService) {}

  @Get()
  getDashboard(@Query('camera_id') cameraIdRaw?: string) {
    let cameraId: number | undefined;
    if (cameraIdRaw !== undefined && cameraIdRaw !== '') {
      if (!/^\d+$/.test(cameraIdRaw)) throw new BadRequestException('invalid camera_id');
      const parsed = Number(cameraIdRaw);
      if (!Number.isInteger(parsed) || parsed <= 0) throw new BadRequestException('invalid camera_id');
      cameraId = parsed;
    }
    return this.dashboard.getDashboard(cameraId);
  }
}
