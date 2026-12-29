import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/auth.guards.js';
import { CamerasService } from './cameras.service.js';

@Controller('api/cameras')
@UseGuards(SessionGuard)
export class CamerasController {
  constructor(@Inject(CamerasService) private readonly cameras: CamerasService) {}

  @Get()
  list() {
    return { cameras: this.cameras.list() };
  }
}
