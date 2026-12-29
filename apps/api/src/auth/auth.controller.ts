import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from './auth.service.js';
import { SessionGuard } from './auth.guards.js';

@Controller('api/auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('login')
  @HttpCode(200)
  login(
    @Body() body: { password?: string },
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ip = req.ip || 'unknown';
    this.auth.recordLoginAttempt(ip);
    if (!body?.password || !this.auth.checkPassword(body.password)) {
      throw new UnauthorizedException('invalid password');
    }
    this.auth.clearLoginAttempts(ip);
    const token = this.auth.issueSessionCookie(reply);
    return { ok: true, csrf: this.auth.issueCsrf(token) };
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  logout(@Res({ passthrough: true }) reply: FastifyReply) {
    this.auth.clearSessionCookie(reply);
    return { ok: true };
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me() {
    return {
      user: 'user',
      version: process.env.VIOFOSYNC_VERSION ?? '3.0.0-alpha.1',
      password_required: this.auth.passwordRequired,
    };
  }

  @Get('check')
  @HttpCode(204)
  check(@Req() req: FastifyRequest) {
    if (this.auth.passwordRequired) {
      const token = this.auth.getSessionCookie(req);
      if (!this.auth.validateSession(token)) {
        throw new UnauthorizedException('authentication required');
      }
    }
  }

  @Get('csrf')
  @UseGuards(SessionGuard)
  csrf(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    let sessionToken = this.auth.getSessionCookie(req);
    if (!this.auth.validateSession(sessionToken)) {
      if (this.auth.passwordRequired) {
        throw new UnauthorizedException('authentication required');
      }
      sessionToken = this.auth.issueSessionCookie(reply, true);
    }
    return { csrf: this.auth.issueCsrf(sessionToken!) };
  }
}
