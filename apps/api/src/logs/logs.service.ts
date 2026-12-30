import { Inject, Injectable } from '@nestjs/common';
import type { LogEntryDto } from '@viofosync/shared';
import { DbService } from '../db/db.service.js';
import { HubService } from '../hub/hub.service.js';

export const LOG_LEVELS: Record<string, number> = {
  DEBUG: 10,
  INFO: 20,
  WARNING: 30,
  ERROR: 40,
  CRITICAL: 50,
};

const MAX_LOG_ROWS = 10_000;

@Injectable()
export class LogsService {
  private writes = 0;

  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(HubService) private readonly hub: HubService,
  ) {}

  write(level: keyof typeof LOG_LEVELS, logger: string, message: string, excText: string | null = null): LogEntryDto {
    const levelno = LOG_LEVELS[level] ?? 20;
    const ts = Date.now() / 1000;
    const info = this.db.sqlite
      .prepare('INSERT INTO app_log (ts, levelno, level, logger, message, exc_text) VALUES (?, ?, ?, ?, ?, ?)')
      .run(ts, levelno, level, logger, message, excText);

    this.writes += 1;
    if (this.writes % 200 === 0) {
      this.db.sqlite
        .prepare(
          'DELETE FROM app_log WHERE id < (SELECT id FROM app_log ORDER BY id DESC LIMIT 1 OFFSET ?)',
        )
        .run(MAX_LOG_ROWS - 1);
    }

    const entry: LogEntryDto = {
      id: Number(info.lastInsertRowid),
      ts,
      levelno,
      level,
      logger,
      message,
      exc_text: excText,
    };
    this.hub.broadcast({ type: 'log_entry', data: entry });
    return entry;
  }

  info(logger: string, message: string): LogEntryDto {
    return this.write('INFO', logger, message);
  }

  warn(logger: string, message: string): LogEntryDto {
    return this.write('WARNING', logger, message);
  }

  error(logger: string, message: string, excText: string | null = null): LogEntryDto {
    return this.write('ERROR', logger, message, excText);
  }

  query(opts: {
    level?: string;
    logger?: string;
    q?: string;
    before?: number;
    limit?: number;
  }): LogEntryDto[] {
    const minLevelno = LOG_LEVELS[(opts.level ?? 'WARNING').toUpperCase()] ?? LOG_LEVELS.WARNING;
    const clauses = ['levelno >= ?'];
    const params: unknown[] = [minLevelno];

    if (opts.logger?.trim()) {
      clauses.push('logger LIKE ?');
      params.push(`%${opts.logger.trim()}%`);
    }
    if (opts.q?.trim()) {
      clauses.push('(message LIKE ? OR COALESCE(exc_text, \'\') LIKE ?)');
      const like = `%${opts.q.trim()}%`;
      params.push(like, like);
    }
    if (opts.before && Number.isFinite(opts.before)) {
      clauses.push('id < ?');
      params.push(opts.before);
    }
    const limit = Math.max(1, Math.min(1000, opts.limit ?? 200));
    params.push(limit);

    const rows = this.db.sqlite
      .prepare(
        `SELECT id, ts, levelno, level, logger, message, exc_text
         FROM app_log
         WHERE ${clauses.join(' AND ')}
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(...params) as LogEntryDto[];
    return rows;
  }
}
