import { Controller, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/auth.guards.js';
import { LogsService } from './logs.service.js';

@Controller('api/logs')
@UseGuards(SessionGuard)
export class LogsController {
  constructor(@Inject(LogsService) private readonly logs: LogsService) {}

  @Get()
  list(
    @Query('level') level = 'WARNING',
    @Query('logger') logger?: string,
    @Query('q') q?: string,
    @Query('before') before?: string,
    @Query('limit') limit?: string,
  ) {
    const entries = this.logs.query({
      level,
      logger,
      q,
      before: before ? Number(before) : undefined,
      limit: limit ? Number(limit) : 200,
    });
    return { entries };
  }
}
