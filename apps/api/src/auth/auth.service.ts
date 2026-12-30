import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SettingsService } from '../config/settings.service.js';

export const SESSION_COOKIE = 'viofosync_session';
export const SESSION_MAX_AGE_S = 14 * 24 * 3600;
export const CSRF_MAX_AGE_S = 4 * 3600;
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_ATTEMPTS = 5;

function signTimed(payload: Record<string, unknown>, secret: string, salt: string): string {
  const body = Buffer.from(JSON.stringify({ ...payload, _t: Math.floor(Date.now() / 1000) }), 'utf8').toString(
    'base64url',
  );
  const sig = crypto.createHmac('sha256', `${salt}:${secret}`).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyTimed(
  token: string | undefined,
  secret: string,
  salt: string,
  maxAgeS: number,
): Record<string, unknown> | null {
  if (!token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', `${salt}:${secret}`).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    const ts = Number(parsed._t);
    if (!Number.isFinite(ts)) return null;
    const age = Math.floor(Date.now() / 1000) - ts;
    if (age < -60 || age > maxAgeS) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

@Injectable()
export class AuthService {
  private readonly loginAttempts = new Map<string, number[]>();

  constructor(@Inject(SettingsService) private readonly settings: SettingsService) {}

  get passwordRequired(): boolean {
    return this.settings.get().password_required;
  }

  checkPassword(candidate: string): boolean {
    const hash = this.settings.get().WEB_PASSWORD_HASH;
    if (!hash || !candidate) return false;
    try {
      return bcrypt.compareSync(candidate, hash);
    } catch {
      return false;
    }
  }

  recordLoginAttempt(ip: string): void {
    const now = Date.now();
    for (const [k, list] of this.loginAttempts.entries()) {
      const pruned = list.filter((ts) => now - ts <= LOGIN_WINDOW_MS);
      if (pruned.length === 0) this.loginAttempts.delete(k);
      else this.loginAttempts.set(k, pruned);
    }
    const bucket = this.loginAttempts.get(ip) ?? [];
    if (bucket.length >= LOGIN_MAX_ATTEMPTS) {
      throw new HttpException('too many login attempts, slow down', HttpStatus.TOO_MANY_REQUESTS);
    }
    bucket.push(now);
    this.loginAttempts.set(ip, bucket);
  }

  clearLoginAttempts(ip: string): void {
    this.loginAttempts.delete(ip);
  }

  issueSessionToken(withoutPassword = false): string {
    const payload: Record<string, unknown> = { sub: 'user' };
    if (withoutPassword) payload.nopw = true;
    return signTimed(payload, this.settings.get().SESSION_SECRET, 'viofosync.session');
  }

  private isSecureRequest(req?: FastifyRequest): boolean {
    if (!req) return false;
    const xfProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
    return req.protocol === 'https' || xfProto === 'https';
  }

  issueSessionCookie(reply: FastifyReply, withoutPassword = false, req?: FastifyRequest): string {
    const token = this.issueSessionToken(withoutPassword);
    const secure = this.isSecureRequest(req) ? '; Secure' : '';
    reply.header(
      'Set-Cookie',
      `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_MAX_AGE_S}; HttpOnly; SameSite=Lax${secure}`,
    );
    return token;
  }

  clearSessionCookie(reply: FastifyReply, req?: FastifyRequest): void {
    const secure = this.isSecureRequest(req) ? '; Secure' : '';
    reply.header(
      'Set-Cookie',
      `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`,
    );
  }

  validateSession(token: string | undefined): boolean {
    const payload = verifyTimed(token, this.settings.get().SESSION_SECRET, 'viofosync.session', SESSION_MAX_AGE_S);
    if (!payload) return false;
    if (this.passwordRequired && payload.nopw) return false;
    return true;
  }

  issueCsrf(sessionToken: string): string {
    return signTimed({ s: sessionToken }, this.settings.get().SESSION_SECRET, 'viofosync.csrf');
  }

  validateCsrf(csrfToken: string | undefined, sessionToken: string | undefined): boolean {
    if (!csrfToken || !sessionToken) return false;
    const payload = verifyTimed(csrfToken, this.settings.get().SESSION_SECRET, 'viofosync.csrf', CSRF_MAX_AGE_S);
    if (!payload) return false;
    return payload.s === sessionToken;
  }

  getSessionCookie(req: FastifyRequest): string | undefined {
    const cookies = (req as FastifyRequest & { cookies?: Record<string, string> }).cookies;
    if (cookies && cookies[SESSION_COOKIE]) return cookies[SESSION_COOKIE];
    return parseCookieHeader(req.headers.cookie)[SESSION_COOKIE];
  }
}
