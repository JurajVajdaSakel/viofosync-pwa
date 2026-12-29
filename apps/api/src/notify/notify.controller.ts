import { BadRequestException, Body, Controller, Get, Inject, Post, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { NotifyService } from './notify.service.js';

@Controller('api/notify')
@UseGuards(SessionGuard)
export class NotifyController {
  constructor(@Inject(NotifyService) private readonly notify: NotifyService) {}

  @Get('vapid-public-key')
  vapidKey() {
    return { public_key: this.notify.getVapidKeys().publicKeyB64 };
  }

  @Post('push/subscribe')
  @UseGuards(CsrfGuard)
  subscribe(
    @Body() body: { endpoint?: string; keys?: { p256dh?: string; auth?: string } },
    @Req() req: FastifyRequest,
  ) {
    if (!body?.endpoint || !body.keys?.p256dh || !body.keys?.auth) {
      throw new BadRequestException('endpoint and keys.{p256dh,auth} are required');
    }
    this.notify.subscribePush({
      endpoint: body.endpoint,
      keys: body.keys,
      user_agent: String(req.headers['user-agent'] ?? ''),
    });
    return { ok: true };
  }

  @Post('push/unsubscribe')
  @UseGuards(CsrfGuard)
  unsubscribe(@Body() body: { endpoint?: string }) {
    if (!body?.endpoint) throw new BadRequestException('endpoint is required');
    return { ok: true, ...this.notify.unsubscribePush(body.endpoint) };
  }

  @Post('test')
  @UseGuards(CsrfGuard)
  async testAlert() {
    const res = await this.notify.notifyEvent('test', 'ViofoSync Test Alert', 'Notifications are configured properly.');
    return { ok: true, ...res };
  }
}
