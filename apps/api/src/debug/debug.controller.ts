import os from 'node:os';
import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { SessionGuard } from '../auth/auth.guards.js';
import { SettingsService } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';
import { detectMountFstype } from '../db/migrator.js';
import { LogsService } from '../logs/logs.service.js';
import { StorageService } from '../storage/storage.service.js';

const STARTED_AT = Date.now();

export function maskAddress(value: string | null | undefined): string {
  if (!value) return '';
  if (value.includes(':')) {
    const lastColon = value.lastIndexOf(':');
    const host = value.slice(0, lastColon);
    const suffix = value.slice(lastColon + 1);
    if (/^\d+$/.test(suffix) && (host.includes('.') || !host.includes(':'))) {
      return `${maskAddress(host)}:${suffix}`;
    }
    const parts = value.split(':');
    if (parts.length >= 3) {
      return [parts[0], ...parts.slice(1, -1).map(() => 'x'), parts[parts.length - 1]].join(':');
    }
    return value;
  }
  const parts = value.split('.');
  if (parts.length >= 3) {
    return [parts[0], ...parts.slice(1, -1).map(() => 'x'), parts[parts.length - 1]].join('.');
  }
  if (parts.length === 2) return `${parts[0]}.x`;
  return value;
}

@Controller('api')
@UseGuards(SessionGuard)
export class DebugController {
  private inflight = false;

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(DbService) private readonly db: DbService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(LogsService) private readonly logs: LogsService,
  ) {}

  @Get('debug-bundle')
  async downloadBundle(@Res() reply: FastifyReply) {
    if (this.inflight) {
      throw new HttpException('a debug bundle is already being generated', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.inflight = true;
    try {
      const snap = this.settings.get();
      const vehicleRows = this.db.sqlite
        .prepare('SELECT address_primary, address_fallback FROM cameras')
        .all() as Array<{ address_primary: string | null; address_fallback: string | null }>;
      const rawAddressSet = new Set<string>();
      for (const v of [
        snap.ADDRESS,
        snap.ADDRESS_FALLBACK,
        snap.MQTT_HOST,
        ...vehicleRows.flatMap((c) => [c.address_primary, c.address_fallback]),
      ]) {
        if (v) rawAddressSet.add(v);
      }
      const rawAddresses = [...rawAddressSet];
      const redact = (text: string) => {
        let out = text;
        for (const a of rawAddresses) {
          out = out.split(a).join(maskAddress(a));
        }
        if (snap.NOMINATIM_EMAIL) out = out.split(snap.NOMINATIM_EMAIL).join('[redacted]');
        if (snap.WEBHOOK_URL) out = out.split(snap.WEBHOOK_URL).join('[redacted]');
        return out;
      };

      const editable = this.settings.toEditableView(snap);
      for (const k of ['ADDRESS', 'ADDRESS_FALLBACK', 'MQTT_HOST']) {
        if (typeof editable[k] === 'string' && editable[k]) {
          editable[k] = maskAddress(editable[k] as string);
        }
      }
      editable.LOCATIONS = `[${snap.LOCATIONS.length} location(s) — redacted]`;
      if (editable.NOMINATIM_EMAIL) editable.NOMINATIM_EMAIL = '[redacted]';
      if (editable.WEBHOOK_URL) editable.WEBHOOK_URL = '[redacted]';

      const usage = this.storage.getUsage();
      const countsRows = this.db.sqlite
        .prepare('SELECT state, COUNT(*) AS n FROM download_queue GROUP BY state')
        .all() as Array<{ state: string; n: number }>;
      const counts = Object.fromEntries(countsRows.map((r) => [r.state, r.n]));
      const recentLogs = this.logs.query({ level: 'WARNING', limit: 50 });

      const md = [
        '# ViofoSync v3 Debug Bundle',
        '',
        `Generated: ${new Date().toISOString()}`,
        '',
        '## Runtime',
        `- App version: ${process.env.VIOFOSYNC_VERSION ?? '3.0.0-alpha.1'}`,
        `- Node.js: ${process.version}`,
        `- Platform: ${os.platform()} ${os.arch()}`,
        `- Uptime: ${Math.floor((Date.now() - STARTED_AT) / 1000)}s`,
        `- Recordings mount: ${detectMountFstype(snap.recordings) ?? 'unknown'}`,
        `- Storage usage: ${usage.mode} (${usage.used_bytes} / ${usage.total_bytes} bytes, ${usage.used_pct ?? 'n/a'}%)`,
        '',
        '## Queue Counts',
        '```json',
        JSON.stringify(counts, null, 2),
        '```',
        '',
        '## Settings (Redacted)',
        '```json',
        JSON.stringify(editable, null, 2),
        '```',
        '',
        '## Recent Warnings/Errors',
        ...recentLogs.map((l) => `- [${l.level}] ${l.logger}: ${redact(l.message)}`),
        '',
      ].join('\n');

      const instance = (snap.INSTANCE_NAME || 'viofosync').replace(/[^A-Za-z0-9_-]/g, '') || 'viofosync';
      const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
      reply.header('Content-Type', 'text/markdown; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="viofosync-debug-${instance}-${stamp}.md"`);
      return reply.send(md);
    } finally {
      this.inflight = false;
    }
  }
}
