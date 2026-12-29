import crypto from 'node:crypto';
import fs from 'node:fs';
import { BadRequestException, GoneException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  getExportPresetSpec,
  type CreatedShareLinkDto,
  type PublicShareInfoDto,
  type ShareLinkDto,
} from '@viofosync/shared';
import { DbService } from '../db/db.service.js';
import { ExportsService } from '../exports/exports.service.js';

interface ShareLinkRow {
  id: number;
  token_hash: string;
  export_job_id: number;
  expires_at: number;
  max_downloads: number | null;
  downloads: number;
  created_at: number;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function toDto(row: ShareLinkRow, nowSec: number): ShareLinkDto {
  const exhausted = row.max_downloads !== null && row.downloads >= row.max_downloads;
  return {
    id: row.id,
    export_job_id: row.export_job_id,
    expires_at: row.expires_at,
    max_downloads: row.max_downloads,
    downloads: row.downloads,
    created_at: row.created_at,
    expired: row.expires_at <= nowSec || exhausted,
  };
}

@Injectable()
export class SharesService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(ExportsService) private readonly exportsSvc: ExportsService,
  ) {}

  createShare(exportJobId: number, opts: { ttl_hours?: number; max_downloads?: number | null }): CreatedShareLinkDto {
    const job = this.exportsSvc.getJob(exportJobId);
    if (job.state !== 'done' || !job.output_path || !fs.existsSync(job.output_path)) {
      throw new BadRequestException('only completed exports with available files can be shared');
    }
    const ttlHours = Math.max(1, Math.min(720, Math.floor(opts.ttl_hours ?? 72)));
    const maxDl =
      opts.max_downloads === undefined || opts.max_downloads === null
        ? null
        : Math.max(1, Math.min(1000, Math.floor(opts.max_downloads)));
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + ttlHours * 3600;
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);

    const res = this.db.sqlite
      .prepare(
        `INSERT INTO share_links (token_hash, export_job_id, expires_at, max_downloads, downloads, created_at)
         VALUES (?, ?, ?, ?, 0, ?)`,
      )
      .run(tokenHash, exportJobId, expiresAt, maxDl, now);
    const row = this.db.sqlite.prepare('SELECT * FROM share_links WHERE id = ?').get(Number(res.lastInsertRowid)) as ShareLinkRow;
    return { ...toDto(row, now), token, url: `/s/${token}` };
  }

  listForExport(exportJobId: number): ShareLinkDto[] {
    const now = Math.floor(Date.now() / 1000);
    const rows = this.db.sqlite
      .prepare('SELECT * FROM share_links WHERE export_job_id = ? ORDER BY id DESC')
      .all(exportJobId) as ShareLinkRow[];
    return rows.map((r) => toDto(r, now));
  }

  revoke(shareId: number): { deleted: boolean } {
    const res = this.db.sqlite.prepare('DELETE FROM share_links WHERE id = ?').run(shareId);
    return { deleted: res.changes > 0 };
  }

  private lookupActiveRow(token: string): { row: ShareLinkRow; now: number } {
    const row = this.db.sqlite
      .prepare('SELECT * FROM share_links WHERE token_hash = ?')
      .get(hashToken(token)) as ShareLinkRow | undefined;
    if (!row) throw new NotFoundException('share link not found');
    const now = Math.floor(Date.now() / 1000);
    const exhausted = row.max_downloads !== null && row.downloads >= row.max_downloads;
    if (row.expires_at <= now || exhausted) {
      throw new GoneException('share link has expired or reached its download limit');
    }
    return { row, now };
  }

  private lookupActiveShareAndJob(token: string) {
    const { row, now } = this.lookupActiveRow(token);
    const job = this.exportsSvc.getJob(row.export_job_id);
    if (!job.output_path || !fs.existsSync(job.output_path)) {
      throw new GoneException('shared file is no longer available');
    }
    return { row, now, job, outputPath: job.output_path };
  }

  getPublicInfo(token: string): PublicShareInfoDto {
    const { row, job } = this.lookupActiveShareAndJob(token);
    const spec = getExportPresetSpec(job.preset);
    return {
      title: job.title ?? `Export #${job.id}`,
      preset: job.preset,
      ext: spec.ext,
      mime: spec.mime,
      output_bytes: job.output_bytes,
      expires_at: row.expires_at,
      max_downloads: row.max_downloads,
      downloads: row.downloads,
    };
  }

  resolvePublicFile(token: string, countDownload: boolean): { path: string; mime: string; filename: string } {
    const { row, now, job, outputPath } = this.lookupActiveShareAndJob(token);
    if (countDownload) {
      const upd = this.db.sqlite
        .prepare(
          `UPDATE share_links
           SET downloads = downloads + 1
           WHERE id = ? AND expires_at > ? AND (max_downloads IS NULL OR downloads < max_downloads)`,
        )
        .run(row.id, now);
      if (upd.changes === 0) throw new GoneException('share link has expired or reached its download limit');
    }
    const spec = getExportPresetSpec(job.preset);
    const filename = this.exportsSvc.formatJobDownloadName(job, spec.ext);
    return { path: outputPath, mime: spec.mime, filename };
  }
}
