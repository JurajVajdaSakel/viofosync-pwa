import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { streamFileWithByteRange } from '../common/byte-range.js';
import { SharesService } from './shares.service.js';

function parsePosInt(raw: string, label: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new BadRequestException(`invalid ${label}`);
  return n;
}

@Controller('api')
export class SharesController {
  constructor(@Inject(SharesService) private readonly shares: SharesService) {}

  @Post('exports/:id/share')
  @UseGuards(SessionGuard, CsrfGuard)
  create(
    @Param('id') idStr: string,
    @Body() body: { ttl_hours?: number; max_downloads?: number | null },
  ) {
    return this.shares.createShare(parsePosInt(idStr, 'export job id'), body ?? {});
  }

  @Get('exports/:id/shares')
  @UseGuards(SessionGuard)
  list(@Param('id') idStr: string) {
    return { shares: this.shares.listForExport(parsePosInt(idStr, 'export job id')) };
  }

  @Delete('shares/:id')
  @UseGuards(SessionGuard, CsrfGuard)
  revoke(@Param('id') idStr: string) {
    return this.shares.revoke(parsePosInt(idStr, 'share id'));
  }

  @Get('shares/public/:token')
  publicInfo(@Param('token') token: string) {
    return this.shares.getPublicInfo(token);
  }

  @Get('shares/public/:token/file')
  publicFile(
    @Param('token') token: string,
    @Query('inline') inline: string | undefined,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const isInline = inline === '1' || inline === 'true';
    const file = this.shares.resolvePublicFile(token, !isInline);
    return streamFileWithByteRange(req, reply, file.path, {
      mime: file.mime,
      filename: file.filename,
      inline: isInline,
      cacheControl: 'no-store',
    });
  }
}
