import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  BadRequestException,
  Body,
  Controller,
  HttpException,
  HttpStatus,
  Inject,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { isRoSource, parseViofoFilename } from '@viofosync/shared';
import { ArchiveService } from '../archive/archive.service.js';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { SettingsService } from '../config/settings.service.js';
import { QueueService } from '../queue/queue.service.js';
import { StorageService } from '../storage/storage.service.js';

const STAGING_DIRNAME = '.import-staging';
const UPLOAD_PART_SUFFIX = '.part';

interface ScannedImportItem {
  basename: string;
  srcPath: string;
  relPath: string;
  sizeBytes: number;
  timestamp: number;
  camera: string;
  isRo: boolean;
  present: boolean;
}

@Controller('api/import')
@UseGuards(SessionGuard)
export class ImportsController {
  private importRunning = false;

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(QueueService) private readonly queue: QueueService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(ArchiveService) private readonly archive: ArchiveService,
  ) {}

  private resolveRoot(override?: string | null): string {
    const snap = this.settings.get();
    const defaultRoot = (snap.IMPORT_PATH || path.join(snap.recordings, 'import')).trim();
    const raw = (override?.trim() || defaultRoot).trim();
    if (raw.includes('\0')) {
      throw new BadRequestException('invalid import path');
    }
    const allowedBases = [path.resolve(snap.recordings)];
    if (snap.IMPORT_PATH) allowedBases.push(path.resolve(snap.IMPORT_PATH));
    const resolved = path.resolve(raw);
    const isAllowed = allowedBases.some((base) => resolved === base || resolved.startsWith(base + path.sep));
    if (!isAllowed) {
      throw new BadRequestException('import path outside allowed directories');
    }
    return resolved;
  }

  @Post('scan')
  @UseGuards(CsrfGuard)
  async scan(@Body() body: { path?: string | null }) {
    const root = this.resolveRoot(body?.path);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new BadRequestException(`not a readable directory: ${root}`);
    }
    const man = await this.scanSourceAsync(root);
    const snap = this.settings.get();
    let crossVolume = false;
    try {
      crossVolume = fs.statSync(root).dev !== fs.statSync(snap.recordings).dev;
    } catch {
      crossVolume = false;
    }
    return {
      path: root,
      cross_volume: crossVolume,
      total_bytes: man.totalBytes,
      present_count: man.items.filter((i) => i.present).length,
      recognised: man.items.map((i) => ({
        basename: i.basename,
        rel_path: i.relPath,
        size_bytes: i.sizeBytes,
        timestamp: i.timestamp,
        camera: i.camera,
        is_ro: i.isRo,
        present: i.present,
      })),
      skipped_count: man.skippedCount,
    };
  }

  @Post('present')
  @UseGuards(CsrfGuard)
  present(@Body() body: { files?: Array<{ name: string; size?: number }> }) {
    const files = body?.files ?? [];
    const presentSet: string[] = [];
    for (const f of files) {
      const parsed = parseViofoFilename(f.name);
      if (!parsed) continue;
      const ro = isRoSource(f.name);
      const dest = this.queue.destPathFor(parsed.basename, parsed.timestamp, ro);
      if (this.queue.hasLocalCopy(dest, f.size ?? 0)) {
        presentSet.push(f.name);
      }
    }
    const skipped = [...this.queue.skipListedNames(files.map((f) => f.name))].sort();
    return { present: presentSet.sort(), skipped };
  }

  private async scanSourceAsync(root: string): Promise<{ items: ScannedImportItem[]; skippedCount: number; totalBytes: number }> {
    const items: ScannedImportItem[] = [];
    let skippedCount = 0;
    let totalBytes = 0;
    const walk = async (dir: string): Promise<void> => {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          await walk(full);
          continue;
        }
        if (!e.isFile()) continue;
        const parsed = parseViofoFilename(e.name);
        if (!parsed) {
          skippedCount += 1;
          continue;
        }
        let sizeBytes = 0;
        try {
          sizeBytes = (await fs.promises.stat(full)).size;
        } catch {
          skippedCount += 1;
          continue;
        }
        const relPath = path.relative(root, full);
        const ro = isRoSource(relPath);
        const dest = this.queue.destPathFor(parsed.basename, parsed.timestamp, ro);
        const present = this.queue.hasLocalCopy(dest, sizeBytes);
        totalBytes += sizeBytes;
        items.push({
          basename: parsed.basename,
          srcPath: full,
          relPath,
          sizeBytes,
          timestamp: parsed.timestamp,
          camera: parsed.camera,
          isRo: ro,
          present,
        });
      }
    };
    await walk(root);
    return { items, skippedCount, totalBytes };
  }

  @Post('ingest')
  @UseGuards(CsrfGuard)
  ingest(@Body() body: { path?: string | null }) {
    if (this.importRunning) {
      throw new HttpException('import already running', HttpStatus.CONFLICT);
    }
    const root = this.resolveRoot(body?.path);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new BadRequestException(`not a readable directory: ${root}`);
    }
    this.importRunning = true;
    void (async () => {
      try {
        const man = await this.scanSourceAsync(root);
        const skipped = this.queue.skipListedNames(man.items.map((i) => i.basename));
        for (const it of man.items) {
          if (it.present || skipped.has(it.basename)) continue;
          if (!this.storage.makeRoomFor(it.sizeBytes, it.timestamp)) continue;
          const dest = this.queue.destPathFor(it.basename, it.timestamp, it.isRo);
          await fs.promises.mkdir(path.dirname(dest), { recursive: true });
          const tmp = `${dest}${UPLOAD_PART_SUFFIX}`;
          await fs.promises.copyFile(it.srcPath, tmp);
          await fs.promises.rename(tmp, dest);
          this.archive.indexSingleFile(dest);
        }
      } finally {
        this.importRunning = false;
      }
    })();
    return { ok: true, started: true };
  }

  @Post('upload')
  @UseGuards(CsrfGuard)
  async upload(@Req() req: FastifyRequest) {
    const rel = String(req.headers['x-import-path'] ?? '');
    const name = path.basename(rel.replace(/\\/g, '/'));
    const parsed = parseViofoFilename(name);
    if (!parsed) return { status: 'not_recognised', filename: name };

    const expectedSize = Number(req.headers['x-import-size'] ?? req.headers['content-length'] ?? 0) || 0;
    const isRo = isRoSource(rel);
    const dest = this.queue.destPathFor(parsed.basename, parsed.timestamp, isRo);
    if (this.queue.hasLocalCopy(dest, expectedSize)) {
      return { status: 'already_present', filename: name };
    }
    if (this.queue.skipListedNames([name]).has(name)) {
      return { status: 'skipped', filename: name };
    }
    if (!this.storage.makeRoomFor(expectedSize, parsed.timestamp)) {
      return { status: 'over_quota_older', filename: name };
    }

    const snap = this.settings.get();
    const staging = path.join(snap.recordings, STAGING_DIRNAME);
    fs.mkdirSync(staging, { recursive: true });
    const tmp = path.join(staging, `${parsed.basename}.${crypto.randomUUID()}${UPLOAD_PART_SUFFIX}`);
    let written = 0;

    try {
      const fileOut = fs.createWriteStream(tmp);
      const stream = (req.body as NodeJS.ReadableStream | undefined) ?? req.raw;
      stream.on('data', (chunk: Buffer | string) => {
        written += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
      });
      await pipeline(stream, fileOut);
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // Ignore
      }
      return { status: 'error', filename: name, detail: err instanceof Error ? err.message : String(err) };
    }

    if (expectedSize > 0 && written !== expectedSize) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // Ignore
      }
      return { status: 'error', filename: name, detail: 'size mismatch' };
    }

    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    await fs.promises.rename(tmp, dest);
    this.archive.indexSingleFile(dest);
    return { status: 'imported', filename: parsed.basename, size_bytes: written };
  }
}
