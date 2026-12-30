import net from 'node:net';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Optional,
  Post,
  Put,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ProbeResultDto } from '@viofosync/shared';
import { AuthService } from '../auth/auth.service.js';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { NovatekService } from '../novatek/novatek.service.js';
import { SettingsService } from './settings.service.js';

export function probeTcpAddress(address: string, timeoutMs = 3000): Promise<ProbeResultDto> {
  const trimmed = (address ?? '').trim();
  if (!trimmed) return Promise.resolve({ ok: false, error: 'address is empty' });
  const cleaned = trimmed.replace(/^https?:\/\//i, '').split('/')[0];
  let host = cleaned;
  let port = 80;
  if (cleaned.startsWith('[')) {
    const closeIdx = cleaned.indexOf(']');
    host = cleaned.slice(1, closeIdx);
    const rest = cleaned.slice(closeIdx + 1);
    if (rest.startsWith(':') && /^\d+$/.test(rest.slice(1))) {
      port = Number(rest.slice(1));
    }
  } else {
    const parts = cleaned.split(':');
    if (parts.length === 2 && /^\d+$/.test(parts[1])) {
      host = parts[0];
      port = Number(parts[1]);
    }
  }

  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (res: ProbeResultDto) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(res);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish({ ok: true, latency_ms: Date.now() - started }));
    socket.once('timeout', () => finish({ ok: false, error: 'connection timed out' }));
    socket.once('error', (err) => finish({ ok: false, error: String(err.message).slice(0, 200) }));
  });
}

@Controller('api/settings')
@UseGuards(SessionGuard)
export class SettingsController {
  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Optional() @Inject(NovatekService) private readonly novatek?: NovatekService,
  ) {}

  @Get()
  getSettings() {
    const snap = this.settings.get();
    return {
      editable: this.settings.toEditableView(snap),
      readonly: this.settings.getReadonly(),
      restart_required_keys: this.settings.getRestartRequiredKeys(),
      schema: this.settings.getSchemaTypes(),
    };
  }

  @Put()
  @UseGuards(CsrfGuard)
  putSettings(@Body() body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('body must be an object');
    }
    try {
      const snap = this.settings.update(body as Record<string, unknown>, 'admin');
      return {
        editable: this.settings.toEditableView(snap),
        readonly: this.settings.getReadonly(),
        restart_required_keys: this.settings.getRestartRequiredKeys(Object.keys(body)),
        applied_keys: Object.keys(body).sort(),
      };
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('test-dashcam')
  @UseGuards(CsrfGuard)
  async testDashcam(@Body() body: { address?: string }): Promise<ProbeResultDto> {
    const address = body?.address ?? '';
    const tcp = await probeTcpAddress(address);
    if (!tcp.ok || !this.novatek) return tcp;
    try {
      const ping = await this.novatek.ping(address, 3_000);
      return {
        ok: true,
        latency_ms: tcp.latency_ms,
        novatek_ok: ping.ok,
      };
    } catch {
      return {
        ok: true,
        latency_ms: tcp.latency_ms,
        novatek_ok: false,
      };
    }
  }

  @Post('password')
  @UseGuards(CsrfGuard)
  changePassword(
    @Body() body: { current?: string; new_password?: string; logout_others?: boolean },
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (!body?.current || !this.auth.checkPassword(body.current)) {
      throw new UnauthorizedException('current password incorrect');
    }
    try {
      this.settings.setPassword(body.new_password ?? '', 'admin');
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
    if (body.logout_others) {
      this.settings.rotateSessionSecret('admin');
      const token = this.auth.issueSessionCookie(reply, false, req);
      return { ok: true, csrf: this.auth.issueCsrf(token) };
    }
    return { ok: true };
  }

  @Post('rotate-secret')
  @UseGuards(CsrfGuard)
  rotateSecret(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    this.settings.rotateSessionSecret('admin');
    this.auth.clearSessionCookie(reply, req);
    return { ok: true };
  }

  @Post('restart')
  @HttpCode(202)
  @UseGuards(CsrfGuard)
  restart(@Req() _req: FastifyRequest) {
    if (process.env.VIOFOSYNC_RESTART_DISABLED !== '1') {
      setTimeout(() => {
        process.kill(process.pid, 'SIGTERM');
      }, 500).unref();
    }
    return { ok: true };
  }
}
