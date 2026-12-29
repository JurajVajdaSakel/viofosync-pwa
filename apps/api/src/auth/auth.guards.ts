import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { AuthService } from './auth.service.js';

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.auth.passwordRequired) return true;
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const token = this.auth.getSessionCookie(req);
    if (!this.auth.validateSession(token)) {
      throw new UnauthorizedException('authentication required');
    }
    return true;
  }
}

@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const sessionToken = this.auth.getSessionCookie(req);
    const csrfHeader = req.headers['x-csrf-token'];
    const csrfToken = Array.isArray(csrfHeader) ? csrfHeader[0] : csrfHeader;
    if (!this.auth.validateCsrf(csrfToken, sessionToken)) {
      throw new ForbiddenException('invalid or missing CSRF token');
    }
    return true;
  }
}
