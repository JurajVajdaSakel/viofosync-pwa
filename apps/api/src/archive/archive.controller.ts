import fs from 'node:fs';
import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SessionGuard } from '../auth/auth.guards.js';
import { ArchiveService } from './archive.service.js';

function parseByteRange(header: string | undefined, fileSize: number): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!m) return null;
  const [, startStr, endStr] = m;
  if (startStr === '' && endStr === '') return 'unsatisfiable';
  let start: number;
  let end: number;
  if (startStr === '') {
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'unsatisfiable';
    start = Math.max(0, fileSize - suffix);
    end = fileSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? fileSize - 1 : Number(endStr);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
    return 'unsatisfiable';
  }
  end = Math.min(end, fileSize - 1);
  return { start, end };
}

@Controller('api/archive')
@UseGuards(SessionGuard)
export class ArchiveController {
  constructor(@Inject(ArchiveService) private readonly archive: ArchiveService) {}

  @Get('summary')
  summary() {
    return this.archive.getSummary();
  }

  @Get('days')
  days() {
    return { days: this.archive.listDays() };
  }

  /**
   * Native Fastify byte-range (206 Partial Content) video streaming.
   * Eliminates the separate nginx container while cleaning up file descriptors
   * immediately on client disconnect (`reply.raw.on('close', ...)`).
   */
  @Get('clip/:id/video')
  async streamClip(
    @Param('id') idStr: string,
    @Query('inline') inline: string | undefined,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const id = Number(idStr);
    if (!Number.isInteger(id) || id <= 0) throw new NotFoundException('invalid clip id');
    const clip = this.archive.getClipById(id);
    if (!clip || !fs.existsSync(clip.path)) throw new NotFoundException('clip not found');

    const stat = fs.statSync(clip.path);
    const total = stat.size;
    const isInline = inline === '1' || inline === 'true';

    reply.header('Accept-Ranges', 'bytes');
    reply.header('Content-Type', 'video/mp4');
    reply.header('Cache-Control', 'private, max-age=3600');
    if (isInline) {
      reply.header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(clip.basename)}`);
    } else {
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(clip.basename)}`);
    }

    const parsed = parseByteRange(req.headers.range, total);
    if (parsed === 'unsatisfiable') {
      reply.code(416);
      reply.header('Content-Range', `bytes */${total}`);
      return reply.send();
    }

    if (parsed) {
      const { start, end } = parsed;
      const stream = fs.createReadStream(clip.path, { start, end });
      reply.raw.once('close', () => {
        if (!stream.destroyed) stream.destroy();
      });
      reply.code(206);
      reply.header('Content-Range', `bytes ${start}-${end}/${total}`);
      reply.header('Content-Length', end - start + 1);
      return reply.send(stream);
    }

    const stream = fs.createReadStream(clip.path);
    reply.raw.once('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    reply.code(200);
    reply.header('Content-Length', total);
    return reply.send(stream);
  }
}
