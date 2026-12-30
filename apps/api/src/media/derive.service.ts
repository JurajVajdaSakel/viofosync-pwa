import fs from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { isGpsCamera, type FilmstripMetaDto, type WaveformPeaksDto } from '@viofosync/shared';
import { resolveMediaBinary } from '../common/media-binary.js';
import { AsyncSemaphore } from '../common/semaphore.js';
import { SettingsService } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';
import { detectDriRenderNode, EncoderProbeService } from '../exports/encoder-probe.service.js';
import { parseMp4Duration } from '../gps/mp4-gps.js';
import { FileRangeReader } from '../novatek/novatek.service.js';

export { resolveMediaBinary };

const FILMSTRIP_INTERVAL_S = 8;
const FILMSTRIP_TILE_W = 160;
const FILMSTRIP_TILE_H = 90;
const WAVEFORM_SAMPLE_RATE = 2000;
const WAVEFORM_BUCKETS_PER_SEC = 10;
const MAX_FFMPEG_CONCURRENCY = 2;
const PROCESS_BOOT_MS = Date.now();

function runExec(bin: string, args: readonly string[], timeoutMs: number): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      proc.kill('SIGKILL');
    }, timeoutMs);
    timer.unref();
    proc.stdout.on('data', (c: Buffer) => outChunks.push(c));
    proc.stderr.on('data', (c: Buffer) => errChunks.push(c));
    proc.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout: Buffer.alloc(0), stderr: err.message });
    });
    proc.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: code ?? -1,
        stdout: Buffer.concat(outChunks),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      });
    });
  });
}

function failedRecently(failMarker: string, sourcePath: string): boolean {
  try {
    const failMtime = fs.statSync(failMarker).mtimeMs;
    if (failMtime < PROCESS_BOOT_MS) return false;
    return failMtime >= fs.statSync(sourcePath).mtimeMs;
  } catch {
    return false;
  }
}

function markFailed(failMarker: string): void {
  try {
    fs.mkdirSync(path.dirname(failMarker), { recursive: true });
    fs.writeFileSync(failMarker, '');
  } catch {
    // Non-fatal
  }
}

function safeUnlink(target: string): void {
  try {
    if (fs.existsSync(target)) fs.unlinkSync(target);
  } catch {
    // Ignore
  }
}

function computeNormalizedPeaks(pcm: Buffer, sampleRate: number, bucketsPerSec: number): number[] {
  const sampleCount = Math.floor(pcm.length / 2);
  if (sampleCount === 0) return [];
  const step = Math.max(1, Math.floor(sampleRate / bucketsPerSec));
  const peaks: number[] = [];
  for (let i = 0; i < sampleCount; i += step) {
    const end = Math.min(sampleCount, i + step);
    let maxAbs = 0;
    for (let j = i; j < end; j++) {
      const val = Math.abs(pcm.readInt16LE(j * 2)) / 32768;
      if (val > maxAbs) maxAbs = val;
    }
    peaks.push(Math.round(maxAbs * 1000) / 1000);
  }
  return peaks;
}

@Injectable()
export class DeriveService implements OnModuleInit, OnModuleDestroy {
  private readonly limiter = new AsyncSemaphore(MAX_FFMPEG_CONCURRENCY);
  private workerTimer: NodeJS.Timeout | null = null;
  private draining = false;
  private stopped = false;

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(DbService) private readonly db: DbService,
    @Optional() @Inject(EncoderProbeService) private readonly encoderProbe?: EncoderProbeService,
  ) {}

  onModuleInit(): void {
    this.reconcileOrphans();
    if (process.env.VIOFOSYNC_DISABLE_WORKERS === '1') return;
    this.scheduleDrain(4_000);
  }

  reconcileOrphans(): number {
    const now = Math.floor(Date.now() / 1000);
    const res = this.db.sqlite
      .prepare("UPDATE derive_queue SET state = 'pending', updated_at = ? WHERE state = 'running'")
      .run(now);
    return res.changes;
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.workerTimer) clearTimeout(this.workerTimer);
    this.workerTimer = null;
  }

  private scheduleDrain(delayMs: number): void {
    if (this.stopped) return;
    if (this.workerTimer) clearTimeout(this.workerTimer);
    this.workerTimer = setTimeout(() => {
      void this.drainQueue();
    }, delayMs);
    this.workerTimer.unref();
  }

  private recordingsRoot(): string {
    return this.settings.get().recordings;
  }

  thumbPath(clipId: number, root = this.recordingsRoot()): string {
    return path.join(root, '.thumbs', `${clipId}.jpg`);
  }

  filmstripImagePath(clipId: number, root = this.recordingsRoot()): string {
    return path.join(root, '.filmstrips', `${clipId}.jpg`);
  }

  filmstripMetaPath(clipId: number, root = this.recordingsRoot()): string {
    return path.join(root, '.filmstrips', `${clipId}.json`);
  }

  waveformPath(clipId: number, root = this.recordingsRoot()): string {
    return path.join(root, '.waveforms', `${clipId}.json`);
  }

  proxyPath(clipId: number, root = this.recordingsRoot()): string {
    return path.join(root, '.proxies', `${clipId}_540p.mp4`);
  }

  artifactPresence(clipId: number, root = this.recordingsRoot()) {
    return {
      has_thumb: fs.existsSync(this.thumbPath(clipId, root)),
      has_filmstrip:
        fs.existsSync(this.filmstripImagePath(clipId, root)) &&
        fs.existsSync(this.filmstripMetaPath(clipId, root)),
      has_proxy: fs.existsSync(this.proxyPath(clipId, root)),
      has_waveform: fs.existsSync(this.waveformPath(clipId, root)),
    };
  }

  enqueue(clipId: number, priority = 0): void {
    const now = Math.floor(Date.now() / 1000);
    this.db.sqlite
      .prepare(
        `INSERT OR IGNORE INTO derive_queue (clip_id, priority, state, attempts, enqueued_at, updated_at)
         VALUES (?, ?, 'pending', 0, ?, ?)`,
      )
      .run(clipId, priority, now, now);
  }

  async ensureDuration(clipId: number, videoPath: string): Promise<number | null> {
    const existing = this.db.sqlite
      .prepare('SELECT duration_s FROM clip_index WHERE id = ?')
      .get(clipId) as { duration_s: number | null } | undefined;
    if (existing?.duration_s && existing.duration_s > 0) return existing.duration_s;

    let dur: number | null = null;
    try {
      const fr = new FileRangeReader(videoPath);
      try {
        dur = await parseMp4Duration(fr);
      } finally {
        fr.close();
      }
    } catch {
      dur = null;
    }

    if (!dur || dur <= 0) {
      const ffprobe = resolveMediaBinary('ffprobe');
      if (ffprobe) {
        const res = await runExec(
          ffprobe,
          ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', videoPath],
          10_000,
        );
        const parsed = Number(res.stdout.toString('utf8').trim());
        if (Number.isFinite(parsed) && parsed > 0) dur = parsed;
      }
    }

    if (dur && dur > 0) {
      this.db.sqlite.prepare('UPDATE clip_index SET duration_s = ? WHERE id = ?').run(dur, clipId);
    }
    return dur;
  }

  private async runAtomicFfmpegJob(
    out: string,
    videoPath: string,
    tmpSuffix: string,
    attempts: ReadonlyArray<{ args: string[]; timeoutMs: number }>,
  ): Promise<string | null> {
    if (fs.existsSync(out) && fs.statSync(out).size > 0) return out;
    const fail = `${out}.fail`;
    if (failedRecently(fail, videoPath)) return null;
    const ffmpeg = resolveMediaBinary('ffmpeg');
    if (!ffmpeg) return null;

    return this.limiter.run(async () => {
      if (fs.existsSync(out) && fs.statSync(out).size > 0) return out;
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const tmp = `${out}.${tmpSuffix}`;
      for (const a of attempts) {
        const res = await runExec(ffmpeg, a.args, a.timeoutMs);
        if (res.code === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 0) {
          fs.renameSync(tmp, out);
          safeUnlink(fail);
          return out;
        }
        safeUnlink(tmp);
      }
      markFailed(fail);
      return null;
    });
  }

  ensureThumb(clipId: number, videoPath: string): Promise<string | null> {
    const out = this.thumbPath(clipId);
    const tmp = `${out}.part.jpg`;
    return this.runAtomicFfmpegJob(out, videoPath, 'part.jpg', [
      { args: ['-loglevel', 'error', '-y', '-ss', '1', '-i', videoPath, '-frames:v', '1', '-vf', 'scale=320:-2', tmp], timeoutMs: 15_000 },
      { args: ['-loglevel', 'error', '-y', '-ss', '0', '-i', videoPath, '-frames:v', '1', '-vf', 'scale=320:-2', tmp], timeoutMs: 15_000 },
    ]);
  }

  private readCachedFilmstrip(clipId: number): { image: string; meta: FilmstripMetaDto } | null {
    const img = this.filmstripImagePath(clipId);
    const metaFile = this.filmstripMetaPath(clipId);
    if (fs.existsSync(img) && fs.existsSync(metaFile)) {
      return { image: img, meta: JSON.parse(fs.readFileSync(metaFile, 'utf8')) as FilmstripMetaDto };
    }
    return null;
  }

  getFilmstripNonBlocking(clipId: number): { image: string; meta: FilmstripMetaDto } | null {
    const cached = this.readCachedFilmstrip(clipId);
    if (cached) return cached;
    this.enqueue(clipId, 2);
    return null;
  }

  getWaveformNonBlocking(clipId: number): WaveformPeaksDto | null {
    const out = this.waveformPath(clipId);
    if (fs.existsSync(out)) {
      return JSON.parse(fs.readFileSync(out, 'utf8')) as WaveformPeaksDto;
    }
    this.enqueue(clipId, 2);
    return null;
  }

  async ensureFilmstrip(clipId: number, videoPath: string): Promise<{ image: string; meta: FilmstripMetaDto } | null> {
    const cached = this.readCachedFilmstrip(clipId);
    if (cached) return cached;
    const img = this.filmstripImagePath(clipId);
    const metaFile = this.filmstripMetaPath(clipId);
    const fail = `${img}.fail`;
    if (failedRecently(fail, videoPath)) return null;
    const ffmpeg = resolveMediaBinary('ffmpeg');
    if (!ffmpeg) return null;

    const dur = (await this.ensureDuration(clipId, videoPath)) ?? FILMSTRIP_INTERVAL_S;
    const frames = Math.max(1, Math.ceil(dur / FILMSTRIP_INTERVAL_S));

    return this.limiter.run(async () => {
      const hit = this.readCachedFilmstrip(clipId);
      if (hit) return hit;
      fs.mkdirSync(path.dirname(img), { recursive: true });
      const tmpImg = `${img}.part.jpg`;
      const scalePad = `scale=${FILMSTRIP_TILE_W}:${FILMSTRIP_TILE_H}:force_original_aspect_ratio=decrease,pad=${FILMSTRIP_TILE_W}:${FILMSTRIP_TILE_H}:(ow-iw)/2:(oh-ih)/2`;
      const vf =
        frames <= 1
          ? scalePad
          : `fps=1/${FILMSTRIP_INTERVAL_S}:round=up:eof_action=pass,${scalePad},tile=${frames}x1`;
      const res = await runExec(ffmpeg, ['-loglevel', 'error', '-y', '-i', videoPath, '-frames:v', '1', '-vf', vf, tmpImg], 60_000);
      if (res.code !== 0 || !fs.existsSync(tmpImg) || fs.statSync(tmpImg).size === 0) {
        safeUnlink(tmpImg);
        markFailed(fail);
        return null;
      }
      const meta: FilmstripMetaDto = {
        frames,
        interval_s: FILMSTRIP_INTERVAL_S,
        tile_w: FILMSTRIP_TILE_W,
        tile_h: FILMSTRIP_TILE_H,
        duration_s: dur,
      };
      const tmpMeta = `${metaFile}.part.json`;
      fs.writeFileSync(tmpMeta, JSON.stringify(meta));
      fs.renameSync(tmpImg, img);
      fs.renameSync(tmpMeta, metaFile);
      safeUnlink(fail);
      return { image: img, meta };
    });
  }

  async ensureWaveform(clipId: number, videoPath: string): Promise<WaveformPeaksDto | null> {
    const out = this.waveformPath(clipId);
    if (fs.existsSync(out)) {
      return JSON.parse(fs.readFileSync(out, 'utf8')) as WaveformPeaksDto;
    }
    const fail = `${out}.fail`;
    if (failedRecently(fail, videoPath)) return null;
    const ffmpeg = resolveMediaBinary('ffmpeg');
    if (!ffmpeg) return null;

    const dur = (await this.ensureDuration(clipId, videoPath)) ?? 0;
    return this.limiter.run(async () => {
      if (fs.existsSync(out)) {
        return JSON.parse(fs.readFileSync(out, 'utf8')) as WaveformPeaksDto;
      }
      const res = await runExec(
        ffmpeg,
        ['-loglevel', 'error', '-i', videoPath, '-vn', '-ac', '1', '-ar', String(WAVEFORM_SAMPLE_RATE), '-f', 's16le', 'pipe:1'],
        30_000,
      );
      if (res.code !== 0) {
        const ffprobe = resolveMediaBinary('ffprobe');
        let genuinelyNoAudio = false;
        if (ffprobe) {
          const probe = await runExec(
            ffprobe,
            ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', videoPath],
            10_000,
          );
          if (probe.code === 0 && probe.stdout.toString('utf8').trim() === '') {
            genuinelyNoAudio = true;
          }
        }
        if (!genuinelyNoAudio) {
          markFailed(fail);
          return null;
        }
      }
      const peaks = res.code === 0 ? computeNormalizedPeaks(res.stdout, WAVEFORM_SAMPLE_RATE, WAVEFORM_BUCKETS_PER_SEC) : [];
      const payload: WaveformPeaksDto = {
        clip_id: clipId,
        duration_s: dur || peaks.length / WAVEFORM_BUCKETS_PER_SEC,
        buckets_per_sec: WAVEFORM_BUCKETS_PER_SEC,
        peaks,
      };
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const tmp = `${out}.part.json`;
      fs.writeFileSync(tmp, JSON.stringify(payload));
      fs.renameSync(tmp, out);
      this.db.sqlite
        .prepare(
          `INSERT OR REPLACE INTO clip_waveforms (clip_id, path, buckets, duration_s, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(clipId, out, peaks.length, payload.duration_s, Math.floor(Date.now() / 1000));
      safeUnlink(fail);
      return payload;
    });
  }

  private buildProxyHwAttempt(encoder: string, videoPath: string, tmp: string): { args: string[]; timeoutMs: number } | null {
    const commonOut = ['-g', '15', '-bf', '0', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', tmp];
    if (encoder === 'h264_qsv') {
      return {
        args: ['-loglevel', 'error', '-y', '-i', videoPath, '-vf', 'scale=960:-2,format=nv12', '-c:v', 'h264_qsv', '-global_quality', '27', ...commonOut],
        timeoutMs: 120_000,
      };
    }
    if (encoder === 'h264_vaapi') {
      return {
        args: ['-loglevel', 'error', '-y', '-vaapi_device', detectDriRenderNode(), '-i', videoPath, '-vf', 'scale=960:-2,format=nv12,hwupload', '-c:v', 'h264_vaapi', '-rc_mode', 'CQP', '-qp', '27', ...commonOut],
        timeoutMs: 120_000,
      };
    }
    if (encoder === 'h264_nvenc') {
      return {
        args: ['-loglevel', 'error', '-y', '-i', videoPath, '-vf', 'scale=960:-2', '-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '27', '-pix_fmt', 'yuv420p', ...commonOut],
        timeoutMs: 120_000,
      };
    }
    if (encoder === 'h264_videotoolbox') {
      return {
        args: ['-loglevel', 'error', '-y', '-i', videoPath, '-vf', 'scale=960:-2', '-c:v', 'h264_videotoolbox', '-q:v', '55', '-pix_fmt', 'yuv420p', ...commonOut],
        timeoutMs: 120_000,
      };
    }
    return null;
  }

  async ensureScrubProxy(clipId: number, videoPath: string): Promise<string | null> {
    const out = this.proxyPath(clipId);
    const tmp = `${out}.part.mp4`;
    const attempts: Array<{ args: string[]; timeoutMs: number }> = [];
    if (this.encoderProbe) {
      try {
        const detected = await this.encoderProbe.probe();
        const hw = this.buildProxyHwAttempt(detected.preferred_h264, videoPath, tmp);
        if (hw) attempts.push(hw);
      } catch {
        // Fall through to software x264
      }
    }
    attempts.push({
      args: [
        '-loglevel', 'error', '-y', '-i', videoPath,
        '-vf', 'scale=960:-2',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-g', '15', '-bf', '0', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart',
        tmp,
      ],
      timeoutMs: 120_000,
    });
    return this.runAtomicFfmpegJob(out, videoPath, 'part.mp4', attempts);
  }

  private async deriveOneItem(
    r: { clip_id: number; path: string; camera: string },
    snap: { DERIVE_THUMBS_EAGER: boolean; DERIVE_FILMSTRIPS_EAGER: boolean; DERIVE_PROXIES_EAGER: boolean },
  ): Promise<void> {
    if (!fs.existsSync(r.path)) return;
    await this.ensureDuration(r.clip_id, r.path);
    if (snap.DERIVE_THUMBS_EAGER) await this.ensureThumb(r.clip_id, r.path);
    if (snap.DERIVE_FILMSTRIPS_EAGER) await this.ensureFilmstrip(r.clip_id, r.path);
    if (snap.DERIVE_PROXIES_EAGER) await this.ensureScrubProxy(r.clip_id, r.path);
    if (isGpsCamera(r.camera)) await this.ensureWaveform(r.clip_id, r.path);
  }

  private async processQueueRow(
    r: { clip_id: number; path: string; camera: string },
    snap: { DERIVE_THUMBS_EAGER: boolean; DERIVE_FILMSTRIPS_EAGER: boolean; DERIVE_PROXIES_EAGER: boolean },
  ): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    this.db.sqlite.prepare("UPDATE derive_queue SET state = 'running', updated_at = ? WHERE clip_id = ?").run(now, r.clip_id);
    try {
      await this.deriveOneItem(r, snap);
      this.db.sqlite
        .prepare("UPDATE derive_queue SET state = 'done', updated_at = ? WHERE clip_id = ?")
        .run(Math.floor(Date.now() / 1000), r.clip_id);
    } catch (err) {
      this.db.sqlite
        .prepare("UPDATE derive_queue SET state = 'failed', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE clip_id = ?")
        .run(err instanceof Error ? err.message : String(err), Math.floor(Date.now() / 1000), r.clip_id);
    }
  }

  async drainQueue(maxItems = 5): Promise<number> {
    if (this.draining || this.stopped) return 0;
    this.draining = true;
    let processed = 0;
    try {
      const snap = this.settings.get();
      const rows = this.db.sqlite
        .prepare(
          `SELECT d.clip_id, c.path, c.camera
           FROM derive_queue d
           JOIN clip_index c ON c.id = d.clip_id
           WHERE d.state = 'pending'
           ORDER BY d.priority ASC, d.clip_id DESC
           LIMIT ?`,
        )
        .all(maxItems) as Array<{ clip_id: number; path: string; camera: string }>;

      for (const r of rows) {
        if (this.stopped) break;
        await this.processQueueRow(r, snap);
        processed += 1;
      }
    } finally {
      this.draining = false;
      this.scheduleDrain(processed > 0 ? 2_000 : 15_000);
    }
    return processed;
  }
}
