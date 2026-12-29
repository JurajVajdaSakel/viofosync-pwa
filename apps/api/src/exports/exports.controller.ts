import fs from 'node:fs';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { EXPORT_PRESETS, exportDownloadName, getExportPresetSpec } from '@viofosync/shared';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { streamFileWithByteRange } from '../common/byte-range.js';
import { SettingsService } from '../config/settings.service.js';
import { ExportsService } from './exports.service.js';

function parseJobId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('invalid export job id');
  return id;
}

@Controller('api/exports')
@UseGuards(SessionGuard)
export class ExportsController {
  constructor(
    @Inject(ExportsService) private readonly exportsSvc: ExportsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  @Get('presets')
  async presets() {
    return {
      presets: EXPORT_PRESETS,
      encoders: await this.exportsSvc.getPresetsAndEncoders(),
    };
  }

  @Get()
  list(@Query('limit') limit?: string) {
    return { jobs: this.exportsSvc.listJobs(limit ? Number(limit) : 100) };
  }

  @Get(':id')
  getOne(@Param('id') idStr: string) {
    return this.exportsSvc.getJob(parseJobId(idStr));
  }

  @Post()
  @UseGuards(CsrfGuard)
  create(@Body() body: unknown) {
    return this.exportsSvc.createJob(body);
  }

  @Post(':id/pause')
  @UseGuards(CsrfGuard)
  pause(@Param('id') idStr: string) {
    return this.exportsSvc.pauseJob(parseJobId(idStr));
  }

  @Post(':id/resume')
  @UseGuards(CsrfGuard)
  resume(@Param('id') idStr: string) {
    return this.exportsSvc.resumeJob(parseJobId(idStr));
  }

  @Post(':id/cancel')
  @UseGuards(CsrfGuard)
  cancel(@Param('id') idStr: string) {
    return this.exportsSvc.cancelJob(parseJobId(idStr));
  }

  @Delete(':id')
  @UseGuards(CsrfGuard)
  remove(@Param('id') idStr: string) {
    return this.exportsSvc.deleteJob(parseJobId(idStr));
  }

  @Get(':id/file')
  file(
    @Param('id') idStr: string,
    @Query('inline') inline: string | undefined,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const job = this.exportsSvc.getJob(parseJobId(idStr));
    if (!job.output_path || !fs.existsSync(job.output_path)) {
      throw new NotFoundException('export output not available');
    }
    const spec = getExportPresetSpec(job.preset);
    const clips: Array<{ timestamp: number }> = [];
    if (job.clip_start) {
      clips.push({ timestamp: job.clip_start });
      if (job.clip_end && job.clip_end > job.clip_start + 60) {
        clips.push({ timestamp: job.clip_end });
      }
    }
    const filename = exportDownloadName(job.type, clips, job.id, this.settings.get().INSTANCE_NAME, spec.ext);
    return streamFileWithByteRange(req, reply, job.output_path, {
      mime: spec.mime,
      filename,
      inline: inline === '1' || inline === 'true',
    });
  }
}
