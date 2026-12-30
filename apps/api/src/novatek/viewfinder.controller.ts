import { Body, Controller, Get, Inject, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { ViewfinderService } from './viewfinder.service.js';

@Controller('api/camera/viewfinder')
@UseGuards(SessionGuard)
export class ViewfinderController {
  constructor(@Inject(ViewfinderService) private readonly viewfinder: ViewfinderService) {}

  @Get('status')
  status(@Query('path') streamPath?: string) {
    return this.viewfinder.getStatus(streamPath);
  }

  @Get('stream.mp4')
  async stream(
    @Query('path') streamPath: string | undefined,
    @Query('transcode') transcode: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    const { proc, cleanup } = await this.viewfinder.openStream(streamPath, transcode === '1' || transcode === 'true');
    reply.header('Content-Type', 'video/mp4');
    reply.header('Cache-Control', 'no-store');
    reply.raw.once('close', cleanup);
    proc.once('close', cleanup);
    return reply.send(proc.stdout);
  }

  @Get('frame.jpg')
  async frame(@Query('path') streamPath: string | undefined, @Res() reply: FastifyReply) {
    const jpg = await this.viewfinder.grabFrame(streamPath);
    reply.header('Content-Type', 'image/jpeg');
    reply.header('Cache-Control', 'no-store');
    return reply.send(jpg);
  }

  @Post('snapshot')
  @UseGuards(CsrfGuard)
  snapshot() {
    return this.viewfinder.takeSnapshot();
  }

  @Post('source')
  @UseGuards(CsrfGuard)
  switchSource(@Body() body: { value?: number }) {
    return this.viewfinder.switchVideoSource(Number(body?.value));
  }
}
