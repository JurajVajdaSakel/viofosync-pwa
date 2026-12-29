import fs from 'node:fs';
import {
  BadRequestException,
  Body,
  Controller,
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
import { buildSpeedRouteGeoJson, type ArchiveEventKind } from '@viofosync/shared';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { GeocodeService } from '../gps/geocode.service.js';
import { DeriveService } from '../media/derive.service.js';
import { ArchiveSearchService } from './archive-search.service.js';
import { ArchiveService } from './archive.service.js';

const PLACEHOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#0f172a"/><rect x="115" y="60" width="90" height="60" rx="8" fill="none" stroke="#38bdf8" stroke-width="3"/><circle cx="160" cy="90" r="14" fill="none" stroke="#38bdf8" stroke-width="3"/></svg>`;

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
  return { start, end: Math.min(end, fileSize - 1) };
}

@Controller('api/archive')
@UseGuards(SessionGuard)
export class ArchiveController {
  constructor(
    @Inject(ArchiveService) private readonly archive: ArchiveService,
    @Inject(ArchiveSearchService) private readonly searchSvc: ArchiveSearchService,
    @Inject(DeriveService) private readonly derive: DeriveService,
    @Inject(GeocodeService) private readonly geocode: GeocodeService,
  ) {}

  private requireClip(idStr: string) {
    const id = Number(idStr);
    if (!Number.isInteger(id) || id <= 0) throw new NotFoundException('invalid clip id');
    const clip = this.archive.getClipById(id);
    if (!clip || !fs.existsSync(clip.path)) throw new NotFoundException('clip not found');
    return clip;
  }

  @Get('summary')
  summary() {
    return this.archive.getSummary();
  }

  @Get('days')
  days(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('driving') driving = 'true',
    @Query('parking') parking = 'true',
    @Query('ro') ro = 'true',
    @Query('camera_id') cameraId?: string,
    @Query('sort') sort: 'asc' | 'desc' = 'desc',
    @Query('page') page = '1',
    @Query('per_page') perPage = '50',
  ) {
    return this.archive.listDaysDetailed({
      from,
      to,
      driving: driving !== 'false',
      parking: parking !== 'false',
      ro: ro !== 'false',
      cameraId: cameraId ? Number(cameraId) : undefined,
      sort,
      page: Number(page),
      perPage: Number(perPage),
    });
  }

  @Get('day/:date')
  dayDetail(
    @Param('date') date: string,
    @Query('driving') driving = 'true',
    @Query('parking') parking = 'true',
    @Query('ro') ro = 'true',
  ) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('bad date format, use YYYY-MM-DD');
    return this.archive.getDayDetail(date, {
      driving: driving !== 'false',
      parking: parking !== 'false',
      ro: ro !== 'false',
    });
  }

  @Get('day/:date/route')
  dayRoute(@Param('date') date: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('bad date format, use YYYY-MM-DD');
    const detail = this.archive.getDayDetail(date);
    return {
      day: date,
      geojson: buildSpeedRouteGeoJson(detail.journeys),
      journeys: detail.journeys,
      stops: detail.stops,
      anomalies: detail.captures.flatMap((c) => c.anomalies),
    };
  }

  @Get('search')
  search(
    @Query('q') q?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('kind') kind?: ArchiveEventKind,
    @Query('anomaly') anomaly?: string,
    @Query('min_speed_kmh') minSpeedKmh?: string,
    @Query('limit') limit?: string,
  ) {
    return this.searchSvc.search({
      q,
      from,
      to,
      kind,
      anomaly,
      minSpeedKmh: minSpeedKmh ? Number(minSpeedKmh) : undefined,
      limit: limit ? Number(limit) : 50,
    });
  }

  @Get('geocode')
  async reverseGeocode(@Query('lat') latStr: string, @Query('lon') lonStr: string) {
    const lat = Number(latStr);
    const lon = Number(lonStr);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new BadRequestException('valid lat and lon are required');
    }
    return this.geocode.reverseGeocode(lat, lon);
  }

  @Get('clip/:id/thumb')
  async thumb(@Param('id') idStr: string, @Res() reply: FastifyReply) {
    const clip = this.requireClip(idStr);
    const out = await this.derive.ensureThumb(clip.id, clip.path);
    if (!out || !fs.existsSync(out)) {
      reply.header('Content-Type', 'image/svg+xml');
      reply.header('Cache-Control', 'public, max-age=300');
      return reply.send(PLACEHOLDER_SVG);
    }
    reply.header('Content-Type', 'image/jpeg');
    reply.header('Cache-Control', 'public, max-age=86400');
    return reply.send(fs.createReadStream(out));
  }

  @Get('clip/:id/filmstrip')
  async filmstripMeta(@Param('id') idStr: string) {
    const clip = this.requireClip(idStr);
    const out = await this.derive.ensureFilmstrip(clip.id, clip.path);
    if (!out) throw new NotFoundException('filmstrip unavailable');
    return out.meta;
  }

  @Get('clip/:id/filmstrip.jpg')
  async filmstripImg(@Param('id') idStr: string, @Res() reply: FastifyReply) {
    const clip = this.requireClip(idStr);
    const out = await this.derive.ensureFilmstrip(clip.id, clip.path);
    if (!out) throw new NotFoundException('filmstrip unavailable');
    reply.header('Content-Type', 'image/jpeg');
    reply.header('Cache-Control', 'public, max-age=86400');
    return reply.send(fs.createReadStream(out.image));
  }

  @Get('clip/:id/waveform')
  async waveform(@Param('id') idStr: string) {
    const clip = this.requireClip(idStr);
    const out = await this.derive.ensureWaveform(clip.id, clip.path);
    if (!out) return { clip_id: clip.id, duration_s: 0, buckets_per_sec: 10, peaks: [] };
    return out;
  }

  @Post('clip/:id/proxy')
  @UseGuards(CsrfGuard)
  async buildProxy(@Param('id') idStr: string) {
    const clip = this.requireClip(idStr);
    const out = await this.derive.ensureScrubProxy(clip.id, clip.path);
    return {
      ok: Boolean(out),
      has_proxy: Boolean(out && fs.existsSync(out)),
      size_bytes: out && fs.existsSync(out) ? fs.statSync(out).size : null,
    };
  }

  @Get('clip/:id/video')
  async streamClip(
    @Param('id') idStr: string,
    @Query('inline') inline: string | undefined,
    @Query('proxy') proxy: string | undefined,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const clip = this.requireClip(idStr);
    const wantsProxy = proxy === '1' || proxy === 'true';
    const proxyFile = this.derive.proxyPath(clip.id);
    const useProxy = wantsProxy && fs.existsSync(proxyFile);
    const targetPath = useProxy ? proxyFile : clip.path;

    const total = fs.statSync(targetPath).size;
    const isInline = inline === '1' || inline === 'true';
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Content-Type', 'video/mp4');
    reply.header('Cache-Control', 'private, max-age=3600');
    reply.header('X-Viofo-Video-Tier', useProxy ? 'proxy' : 'original');
    reply.header(
      'Content-Disposition',
      `${isInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(clip.basename)}`,
    );

    const parsed = parseByteRange(req.headers.range, total);
    if (parsed === 'unsatisfiable') {
      reply.code(416);
      reply.header('Content-Range', `bytes */${total}`);
      return reply.send();
    }

    const start = parsed ? parsed.start : 0;
    const end = parsed ? parsed.end : total - 1;
    const stream = fs.createReadStream(targetPath, { start, end });
    reply.raw.once('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    reply.code(parsed ? 206 : 200);
    if (parsed) reply.header('Content-Range', `bytes ${start}-${end}/${total}`);
    reply.header('Content-Length', end - start + 1);
    return reply.send(stream);
  }

  @Post('rescan')
  @UseGuards(CsrfGuard)
  rescan() {
    return { ok: true, ...this.archive.scan() };
  }

  @Post('extract-gps')
  @UseGuards(CsrfGuard)
  async extractGps(@Query('force') force?: string) {
    return { ok: true, ...(await this.archive.extractGpsForArchive(force === 'true' || force === '1')) };
  }

  @Post('clips/lock')
  @UseGuards(CsrfGuard)
  lockClips(@Body() body: { clip_ids?: number[]; locked?: boolean }) {
    return { ok: true, updated: this.archive.setClipsLocked(body?.clip_ids ?? [], Boolean(body?.locked ?? true)) };
  }

  @Post('clips/delete')
  @UseGuards(CsrfGuard)
  deleteClips(@Body() body: { clip_ids?: number[]; force?: boolean }) {
    return { ok: true, ...this.archive.deleteClips(body?.clip_ids ?? [], Boolean(body?.force)) };
  }
}
