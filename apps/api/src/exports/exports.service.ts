import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BadRequestException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import {
  CHANNEL_FOR_LETTER,
  CreateExportJobSchema,
  JOIN_LETTER_FOR_TYPE,
  PIP_MAIN_FOR_TYPE,
  PIP_PARTNER_FOR_TYPE,
  createDefaultProjectAst,
  exportDownloadName,
  getExportPresetSpec,
  parseClipIds,
  parseViofoFilename,
  type DetectedEncodersDto,
  type EditorProjectAst,
  type ExportEncoderPref,
  type ExportJobDto,
  type ExportJobState,
  type ExportPresetId,
} from '@viofosync/shared';
import { ArchiveService } from '../archive/archive.service.js';
import { SettingsService } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';
import { EditorService } from '../editor/editor.service.js';
import { parseGpxFile } from '../gps/journeys.js';
import type { GpsPoint } from '../gps/mp4-gps.js';
import { HubService } from '../hub/hub.service.js';
import { resolveMediaBinary } from '../common/media-binary.js';
import { NotifyService } from '../notify/notify.service.js';
import { EncoderProbeService } from './encoder-probe.service.js';
import {
  compileSegments,
  packageEvidenceZip,
  renderExportVideo,
  safeUnlinkFile,
  type ResolvedExportSource,
} from './export-runner.js';

interface ExportJobRow {
  id: number;
  type: string;
  clip_ids: string;
  state: ExportJobState;
  progress: number;
  output_path: string | null;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  clip_start: number | null;
  clip_end: number | null;
  preset: string | null;
  title: string | null;
  project_id: number | null;
  encoder: string | null;
  spec_json: string | null;
  output_bytes: number | null;
}

interface StoredSpec {
  day?: string;
  project?: EditorProjectAst;
  encoder_pref?: ExportEncoderPref;
}

function rowToDto(row: ExportJobRow): ExportJobDto {
  return {
    id: row.id,
    type: row.type,
    preset: (row.preset ?? 'mp4_h264') as ExportPresetId,
    title: row.title,
    project_id: row.project_id,
    encoder: row.encoder,
    clip_ids: parseClipIds(row.clip_ids),
    state: row.state,
    progress: row.progress,
    output_path: row.output_path,
    output_bytes: row.output_bytes,
    error: row.error,
    created_at: row.created_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
    clip_start: row.clip_start,
    clip_end: row.clip_end,
  };
}

@Injectable()
export class ExportsService implements OnModuleInit {
  private activeJobId: number | null = null;
  private activeProc: ChildProcess | null = null;
  private activeTemps: string[] = [];
  private processing = false;

  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(HubService) private readonly hub: HubService,
    @Inject(ArchiveService) private readonly archive: ArchiveService,
    @Inject(EditorService) private readonly editor: EditorService,
    @Inject(EncoderProbeService) private readonly probeSvc: EncoderProbeService,
    @Inject(NotifyService) private readonly notify: NotifyService,
  ) {}

  onModuleInit(): void {
    if (process.env.VIOFOSYNC_DISABLE_WORKERS === '1') return;
    this.recoverStartupOrphans();
    setImmediate(() => void this.processNextJob());
  }

  exportsDir(): string {
    const dir = path.join(this.settings.get().recordings, '.exports');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  recoverStartupOrphans(): { removedParts: number; requeued: number } {
    const dir = this.exportsDir();
    let removedParts = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.includes('.part.')) {
        safeUnlinkFile(path.join(dir, entry.name));
        removedParts += 1;
      }
    }
    const res = this.db.sqlite
      .prepare("UPDATE export_jobs SET state = 'queued', progress = 0 WHERE state IN ('running', 'paused')")
      .run();
    return { removedParts, requeued: res.changes };
  }

  async getPresetsAndEncoders(): Promise<DetectedEncodersDto> {
    return this.probeSvc.probe();
  }

  listJobs(limit = 100): ExportJobDto[] {
    const rows = this.db.sqlite
      .prepare('SELECT * FROM export_jobs ORDER BY id DESC LIMIT ?')
      .all(Math.max(1, Math.min(200, limit))) as ExportJobRow[];
    return rows.map(rowToDto);
  }

  getJob(id: number): ExportJobDto {
    const row = this.db.sqlite.prepare('SELECT * FROM export_jobs WHERE id = ?').get(id) as ExportJobRow | undefined;
    if (!row) throw new NotFoundException('export job not found');
    return rowToDto(row);
  }

  private collectDayGpsPoints(dayRows: ReadonlyArray<{ basename: string; path: string; has_gpx: number; timestamp?: number }>): GpsPoint[] {
    const gpsPoints: GpsPoint[] = [];
    for (const r of dayRows) {
      if (!r.has_gpx) continue;
      const p = parseViofoFilename(r.basename);
      gpsPoints.push(...parseGpxFile(`${r.path}.gpx`, r.timestamp ?? p?.timestamp ?? null));
    }
    return gpsPoints;
  }

  private collectClipIdsForWindow(day: string, inTs: number | null, outTs: number | null): number[] {
    const detail = this.archive.getDayDetail(day);
    const first = detail.captures[0];
    const start = inTs ?? first?.key_ts ?? 0;
    const end = outTs ?? (first ? start + first.duration_s : start + 60);
    return detail.captures
      .filter((c) => c.key_ts + c.duration_s > start && c.key_ts < end)
      .flatMap((c) => Object.values(c.slots).map((s) => s?.id).filter((id): id is number => Boolean(id)));
  }

  private lookupClipsSpan(clipIds: readonly number[]): { day: string; minTs: number; maxEndTs: number } | null {
    if (clipIds.length === 0) return null;
    const rows = this.db.queryByJsonList<{ day: string; timestamp: number; dur: number }>(
      `SELECT COALESCE(day_key, date(timestamp, 'unixepoch', 'localtime')) AS day,
              timestamp,
              COALESCE(duration_s, 60) AS dur
       FROM clip_index
       WHERE id IN (SELECT value FROM json_each(?))`,
      clipIds.map(String),
    );
    if (rows.length === 0) return null;
    return {
      day: rows[0].day,
      minTs: Math.min(...rows.map((r) => r.timestamp)),
      maxEndTs: Math.max(...rows.map((r) => r.timestamp + r.dur)),
    };
  }

  private defaultProjectForLegacyType(
    jobType: string,
    inTs: number,
    outTs: number,
    fallbackChannels: readonly string[],
  ): EditorProjectAst {
    const pipMain = PIP_MAIN_FOR_TYPE[jobType];
    const pipPartner = PIP_PARTNER_FOR_TYPE[jobType];
    if (pipMain && pipPartner) {
      const ast = createDefaultProjectAst(inTs, outTs, pipMain, pipPartner);
      ast.segments[0].layout = 'dual_pip';
      return ast;
    }
    const joinLetter = JOIN_LETTER_FOR_TYPE[jobType];
    const joinChannel = joinLetter ? CHANNEL_FOR_LETTER[joinLetter] : undefined;
    if (joinChannel) {
      return createDefaultProjectAst(inTs, outTs, joinChannel, null);
    }
    return createDefaultProjectAst(inTs, outTs, fallbackChannels[0] ?? 'front', fallbackChannels[1] ?? null);
  }

  private resolveCreationWindow(
    input: ReturnType<typeof CreateExportJobSchema.parse>,
    proj: ReturnType<EditorService['getProject']> | null,
    span: { day: string; minTs: number; maxEndTs: number } | null,
  ) {
    const pick = <T>(...vals: Array<T | null | undefined>): T | null => vals.find((v) => v != null) ?? null;
    return {
      title: pick(input.title, proj?.title),
      inTs: pick(input.in_ts, input.clip_start, proj?.in_ts, span?.minTs),
      outTs: pick(input.out_ts, input.clip_end, proj?.out_ts, span?.maxEndTs),
    };
  }

  private resolveCreationSpec(input: ReturnType<typeof CreateExportJobSchema.parse>) {
    const spec: StoredSpec = {
      day: input.day,
      project: input.project as EditorProjectAst | undefined,
      encoder_pref: input.encoder_pref ?? this.settings.get().EXPORT_ENCODER,
    };
    const proj = input.project_id ? this.editor.getProject(input.project_id) : null;
    if (proj) {
      spec.day = spec.day ?? proj.date ?? undefined;
      spec.project = proj.project;
    }
    const span = !spec.day && input.clip_ids?.length ? this.lookupClipsSpan(input.clip_ids) : null;
    if (span) spec.day = span.day;
    const { title, inTs, outTs } = this.resolveCreationWindow(input, proj, span);
    const clipIds =
      input.clip_ids && input.clip_ids.length > 0
        ? input.clip_ids
        : spec.day
          ? this.collectClipIdsForWindow(spec.day, inTs, outTs)
          : [];
    return { title, inTs, outTs, clipIds: [...new Set(clipIds)], spec };
  }

  createJob(raw: unknown): ExportJobDto {
    const parsed = CreateExportJobSchema.safeParse(raw);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'invalid export job');
    }
    const input = parsed.data;
    const { title, inTs, outTs, clipIds, spec } = this.resolveCreationSpec(input);
    const res = this.db.sqlite
      .prepare(
        `INSERT INTO export_jobs (type, clip_ids, state, progress, created_at, clip_start, clip_end, preset, title, project_id, spec_json)
         VALUES (?, ?, 'queued', 0, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.type ?? input.preset,
        JSON.stringify(clipIds),
        Math.floor(Date.now() / 1000),
        inTs,
        outTs,
        input.preset,
        title,
        input.project_id ?? null,
        JSON.stringify(spec),
      );
    const id = Number(res.lastInsertRowid);
    this.hub.broadcast({ type: 'export_changed', data: { job_id: id, state: 'queued' } });
    if (process.env.VIOFOSYNC_DISABLE_WORKERS !== '1') setImmediate(() => void this.processNextJob());
    return this.getJob(id);
  }

  private resolveSourceBounds(
    row: ExportJobRow,
    span: { day: string; minTs: number; maxEndTs: number } | null,
    first: { key_ts: number; duration_s: number } | undefined,
  ): { inTs: number; outTs: number } {
    const inTs = row.clip_start ?? span?.minTs ?? first?.key_ts ?? 0;
    const fallbackOut = first ? first.key_ts + first.duration_s : inTs + 10;
    const outTs = row.clip_end ?? span?.maxEndTs ?? Math.max(inTs + 10, fallbackOut);
    return { inTs, outTs };
  }

  private resolveSource(
    row: ExportJobRow,
    availableEncoders: ReadonlySet<string>,
    hasAss = false,
  ): ResolvedExportSource {
    const spec = row.spec_json ? (JSON.parse(row.spec_json) as StoredSpec) : {};
    const parsedIds = parseClipIds(row.clip_ids);
    const span = !spec.day && parsedIds.length > 0 ? this.lookupClipsSpan(parsedIds) : null;
    const day = spec.day ?? span?.day ?? this.archive.listAllDayKeys()[0];
    if (!day) throw new Error('No archived footage found for export');
    const detail = this.archive.getDayDetail(day);
    const dayRows = this.archive.getAllDayRows(day);
    const first = detail.captures[0];
    const { inTs, outTs } = this.resolveSourceBounds(row, span, first);
    const project = spec.project ?? this.defaultProjectForLegacyType(row.type, inTs, outTs, first?.channels ?? []);

    return {
      jobId: row.id,
      preset: (row.preset ?? 'mp4_h264') as ExportPresetId,
      encoderPref: spec.encoder_pref ?? this.settings.get().EXPORT_ENCODER,
      inTs,
      outTs,
      project,
      captures: detail.captures,
      clipPathById: new Map(dayRows.map((r) => [r.id, r.path])),
      gpsPoints: this.collectDayGpsPoints(dayRows),
      anomalies: detail.captures.flatMap((c) => c.anomalies),
      availableEncoders,
      hasAss,
    };
  }

  async runJobById(jobId: number): Promise<ExportJobDto> {
    const row = this.db.sqlite.prepare('SELECT * FROM export_jobs WHERE id = ?').get(jobId) as ExportJobRow | undefined;
    if (!row) throw new NotFoundException('export job not found');
    const ffmpeg = resolveMediaBinary('ffmpeg');
    if (!ffmpeg) throw new Error('ffmpeg binary not found');
    const ffprobe = resolveMediaBinary('ffprobe');
    const detected = await this.probeSvc.probe();
    const outDir = this.exportsDir();
    const presetSpec = getExportPresetSpec(row.preset);
    const finalPath = path.join(outDir, `export_${row.id}.${presetSpec.ext}`);
    const partPath = path.join(outDir, `${row.id}.part.${presetSpec.ext}`);

    this.activeJobId = row.id;
    this.db.sqlite
      .prepare("UPDATE export_jobs SET state = 'running', started_at = ?, error = NULL WHERE id = ?")
      .run(Math.floor(Date.now() / 1000), row.id);
    this.hub.broadcast({ type: 'export_changed', data: { job_id: row.id, state: 'running' } });

    try {
      const source = this.resolveSource(row, new Set(detected.encoders), Boolean(detected.has_ass));
      const compiled = await compileSegments(ffprobe, source);
      if (compiled.segments.length === 0) throw new Error('No source video clips overlap the export window');

      const callbacks = {
        onSpawn: (proc: ChildProcess, temps: string[]) => {
          this.activeProc = proc;
          this.activeTemps = temps;
        },
        onProgress: (progress: number, phase: string) => {
          this.db.sqlite.prepare('UPDATE export_jobs SET progress = ? WHERE id = ?').run(progress, row.id);
          this.hub.broadcast({ type: 'export_progress', data: { job_id: row.id, progress, state: 'running', phase } });
        },
        onEncoder: (encoder: string) => {
          this.db.sqlite.prepare('UPDATE export_jobs SET encoder = ? WHERE id = ?').run(encoder, row.id);
        },
      };

      if (source.preset === 'evidence_zip') {
        const tmpMp4 = path.join(outDir, `${row.id}.part.mp4`);
        await renderExportVideo(ffmpeg, source, compiled, 'mp4_h264', tmpMp4, outDir, callbacks);
        callbacks.onProgress(0.96, 'packaging_zip');
        await packageEvidenceZip(partPath, tmpMp4, source, outDir);
      } else {
        await renderExportVideo(ffmpeg, source, compiled, source.preset, partPath, outDir, callbacks);
      }

      fs.renameSync(partPath, finalPath);
      const size = fs.statSync(finalPath).size;
      this.db.sqlite
        .prepare("UPDATE export_jobs SET state = 'done', progress = 1, output_path = ?, output_bytes = ?, finished_at = ? WHERE id = ?")
        .run(finalPath, size, Math.floor(Date.now() / 1000), row.id);
      this.hub.broadcast({ type: 'export_progress', data: { job_id: row.id, progress: 1, state: 'done', phase: 'done' } });
      this.hub.broadcast({ type: 'export_changed', data: { job_id: row.id, state: 'done' } });
      void this.notify.notifyEvent('export_done', 'Export Ready', `${row.title ?? `Export #${row.id}`} (${presetSpec.label}) finished.`);
    } catch (err) {
      const cur = this.db.sqlite.prepare('SELECT state FROM export_jobs WHERE id = ?').get(row.id) as { state: string } | undefined;
      for (const f of [...this.activeTemps, partPath]) safeUnlinkFile(f);
      if (cur?.state !== 'cancelled') {
        const msg = err instanceof Error ? err.message : String(err);
        this.db.sqlite
          .prepare("UPDATE export_jobs SET state = 'failed', error = ?, finished_at = ? WHERE id = ?")
          .run(msg, Math.floor(Date.now() / 1000), row.id);
        this.hub.broadcast({ type: 'export_changed', data: { job_id: row.id, state: 'failed' } });
      }
    } finally {
      this.activeJobId = null;
      this.activeProc = null;
      this.activeTemps = [];
    }
    return this.getJob(row.id);
  }

  async processNextJob(): Promise<boolean> {
    if (this.processing) return false;
    const next = this.db.sqlite
      .prepare("SELECT id FROM export_jobs WHERE state = 'queued' ORDER BY id ASC LIMIT 1")
      .get() as { id: number } | undefined;
    if (!next) return false;
    this.processing = true;
    try {
      await this.runJobById(next.id);
      return true;
    } finally {
      this.processing = false;
      setImmediate(() => void this.processNextJob());
    }
  }

  pauseJob(id: number): ExportJobDto {
    if (this.activeJobId === id && this.activeProc) this.activeProc.kill('SIGSTOP');
    this.db.sqlite.prepare("UPDATE export_jobs SET state = 'paused' WHERE id = ? AND state = 'running'").run(id);
    this.hub.broadcast({ type: 'export_changed', data: { job_id: id, state: 'paused' } });
    return this.getJob(id);
  }

  resumeJob(id: number): ExportJobDto {
    if (this.activeJobId === id && this.activeProc) this.activeProc.kill('SIGCONT');
    this.db.sqlite.prepare("UPDATE export_jobs SET state = 'running' WHERE id = ? AND state = 'paused'").run(id);
    this.hub.broadcast({ type: 'export_changed', data: { job_id: id, state: 'running' } });
    return this.getJob(id);
  }

  cancelJob(id: number): ExportJobDto {
    const job = this.getJob(id);
    this.db.sqlite
      .prepare("UPDATE export_jobs SET state = 'cancelled', finished_at = ? WHERE id = ? AND state IN ('queued', 'running', 'paused')")
      .run(Math.floor(Date.now() / 1000), id);
    if (this.activeJobId === id && this.activeProc) {
      if (job.state === 'paused') this.activeProc.kill('SIGCONT');
      this.activeProc.kill('SIGKILL');
    }
    this.hub.broadcast({ type: 'export_changed', data: { job_id: id, state: 'cancelled' } });
    return this.getJob(id);
  }

  formatJobDownloadName(job: ExportJobDto, ext: string): string {
    const clips: Array<{ timestamp: number }> = [];
    if (job.clip_start) {
      clips.push({ timestamp: job.clip_start });
      if (job.clip_end && job.clip_end > job.clip_start + 60) {
        clips.push({ timestamp: job.clip_end });
      }
    }
    return exportDownloadName(job.type, clips, job.id, this.settings.get().INSTANCE_NAME, ext);
  }

  deleteJob(id: number): { deleted: boolean } {
    const job = this.getJob(id);
    if (job.state === 'running' || job.state === 'paused') this.cancelJob(id);
    if (job.output_path) safeUnlinkFile(job.output_path);
    this.db.sqlite.prepare('DELETE FROM share_links WHERE export_job_id = ?').run(id);
    const res = this.db.sqlite.prepare('DELETE FROM export_jobs WHERE id = ?').run(id);
    this.hub.broadcast({ type: 'export_changed', data: { job_id: id, state: 'deleted' } });
    return { deleted: res.changes > 0 };
  }
}
