import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/auth.guards.js';
import { StorageService } from './storage.service.js';

@Controller('api/storage')
@UseGuards(SessionGuard)
export class StorageController {
  constructor(@Inject(StorageService) private readonly storage: StorageService) {}

  @Get('usage')
  getUsage() {
    return this.storage.getUsage();
  }
}
