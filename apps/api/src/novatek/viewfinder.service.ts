import { spawn, type ChildProcess } from 'node:child_process';
import { BadGatewayException, BadRequestException, Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { ViewfinderStatusDto } from '@viofosync/shared';
import { CameraConnectionCoordinator, CameraUnreachableError } from '../cameras/coordinator.service.js';
import { SettingsService } from '../config/settings.service.js';
import { HubService } from '../hub/hub.service.js';
import { resolveMediaBinary } from '../common/media-binary.js';
import { CameraValidationError, NovatekService } from './novatek.service.js';

const SAFE_RTSP_PATH_RE = /^[A-Za-z0-9._/-]{1,48}$/;
const MAX_STREAM_LIFETIME_MS = 300_000;
const DISCOVER_CACHE_TTL_MS = 60_000;

@Injectable()
export class ViewfinderService implements OnModuleDestroy {
  private activeProc: ChildProcess | null = null;
  private activeTimer: NodeJS.Timeout | null = null;
  private activeHost: string | null = null;
  private readonly rtspPathCache = new Map<string, { path: string | null; at: number }>();

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(CameraConnectionCoordinator) private readonly coordinator: CameraConnectionCoordinator,
    @Inject(HubService) private readonly hub: HubService,
    @Inject(NovatekService) private readonly novatek: NovatekService,
  ) {}

  onModuleDestroy(): void {
    this.stopActive();
  }

  validateRtspPath(raw: string | undefined): string {
    const trimmed = (raw ?? 'xxxx.mov').trim().replace(/^\/+/, '');
    if (!SAFE_RTSP_PATH_RE.test(trimmed) || trimmed.includes('..')) {
      throw new BadRequestException('invalid RTSP stream path');
    }
    return trimmed;
  }

  resolveCandidates(): string[] {
    const snap = this.settings.get();
    const status = this.hub.lastState;
    return this.coordinator.orderCandidates(
      snap.ADDRESS,
      snap.ADDRESS_FALLBACK,
      status.dashcam_online ? status.dashcam_address : null,
    );
  }

  resolveHost(): string | null {
    return this.resolveCandidates()[0] ?? null;
  }

  private async discoverRtspPath(host: string): Promise<{ path: string | null; reachable: boolean }> {
    const cached = this.rtspPathCache.get(host);
    if (cached && Date.now() - cached.at < DISCOVER_CACHE_TTL_MS) {
      return { path: cached.path, reachable: cached.path !== null };
    }
    try {
      const discovered = await this.novatek.getLiveViewFormat(host, 1_500);
      this.rtspPathCache.set(host, { path: discovered, at: Date.now() });
      return { path: discovered, reachable: true };
    } catch {
      this.rtspPathCache.set(host, { path: null, at: Date.now() });
      return { path: null, reachable: false };
    }
  }

  private async resolveEffectivePath(host: string, rawPath: string | undefined): Promise<{ path: string; discovered: boolean; reachable: boolean }> {
    if (rawPath !== undefined && rawPath.trim() !== '') {
      return { path: this.validateRtspPath(rawPath), discovered: false, reachable: true };
    }
    const discovered = await this.discoverRtspPath(host);
    if (discovered.path) return { path: discovered.path, discovered: true, reachable: true };
    return { path: 'xxxx.mov', discovered: false, reachable: discovered.reachable };
  }

  async getStatus(rtspPath?: string): Promise<ViewfinderStatusDto> {
    const explicit = rtspPath !== undefined && rtspPath.trim() !== '';
    const host = this.resolveHost();
    const ffmpegAvailable = Boolean(resolveMediaBinary('ffmpeg'));

    let effectivePath = explicit ? this.validateRtspPath(rtspPath) : 'xxxx.mov';
    let discovered = false;
    let videoSourceCmd: number | null = null;
    let videoSourceCurrent: number | null = null;
    let videoSourceOptions: Array<{ index: number; value: string }> = [];

    if (host) {
      const res = await this.resolveEffectivePath(host, explicit ? rtspPath : undefined);
      effectivePath = res.path;
      discovered = res.discovered;
      if (res.reachable) {
        try {
          const src = await this.novatek.getVideoSourceControl(host, 1_500);
          if (src) {
            videoSourceCmd = src.cmd;
            videoSourceCurrent = src.current;
            videoSourceOptions = src.options;
          }
        } catch {
          // Non-fatal: camera may be offline or unsupported
        }
      }
    }

    return {
      available: Boolean(host && ffmpegAvailable),
      ffmpeg_available: ffmpegAvailable,
      host,
      rtsp_path: effectivePath,
      discovered,
      video_source_cmd: videoSourceCmd,
      video_source_current: videoSourceCurrent,
      video_source_options: videoSourceOptions,
    };
  }

  async switchVideoSource(value: number) {
    if (!Number.isInteger(value) || value < 0) {
      throw new BadRequestException('invalid video source index');
    }
    const candidates = this.resolveCandidates();
    if (candidates.length === 0) throw new BadGatewayException('camera address not configured');
    this.stopActive();
    try {
      const { result } = await this.coordinator.withFailover(candidates, (addr) =>
        this.novatek.setSetting(addr, 'CMD_CHANGE_VIDEO_SOURCE', value),
      );
      return result;
    } catch (err) {
      if (err instanceof CameraValidationError) throw new BadRequestException(err.message);
      if (err instanceof CameraUnreachableError) throw new BadGatewayException(`Camera unreachable: ${err.message}`);
      throw err;
    }
  }

  async takeSnapshot() {
    const candidates = this.resolveCandidates();
    if (candidates.length === 0) throw new BadGatewayException('camera address not configured');
    try {
      const { result } = await this.coordinator.withFailover(candidates, (addr) =>
        this.novatek.triggerSnapshot(addr),
      );
      return result;
    } catch (err) {
      if (err instanceof CameraUnreachableError) throw new BadGatewayException(`Camera unreachable: ${err.message}`);
      throw err;
    }
  }

  stopActive(): void {
    if (this.activeTimer) {
      clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
    const hostToStop = this.activeHost;
    this.activeHost = null;
    if (this.activeProc && !this.activeProc.killed) {
      try {
        this.activeProc.kill('SIGKILL');
      } catch {
        // Ignore
      }
    }
    this.activeProc = null;
    if (hostToStop) {
      void this.novatek.setLiveViewActive(hostToStop, false);
    }
  }

  private buildRtspUrlFor(rawHost: string, rtspPath: string): string {
    const stripped = rawHost.replace(/^https?:\/\//i, '').replace(/\/+$/, '').split('/')[0];
    let hostname = stripped;
    if (stripped.startsWith('[')) {
      const closeIdx = stripped.indexOf(']');
      hostname = closeIdx >= 0 ? stripped.slice(0, closeIdx + 1) : stripped;
    } else {
      const hostPortMatch = /^([^:]+):(\d+)$/.exec(stripped);
      if (hostPortMatch) {
        hostname = hostPortMatch[1];
      } else if (stripped.includes(':')) {
        hostname = `[${stripped}]`;
      }
    }
    const rtspPort = process.env.RTSP_PORT?.trim();
    const portSuffix = rtspPort && /^\d+$/.test(rtspPort) ? `:${rtspPort}` : '';
    return `rtsp://${hostname}${portSuffix}/${rtspPath}`;
  }

  async openStream(rawPath: string | undefined, transcode: boolean): Promise<{ proc: ChildProcess; cleanup: () => void }> {
    const ffmpeg = resolveMediaBinary('ffmpeg');
    if (!ffmpeg) throw new BadGatewayException('ffmpeg binary unavailable');
    const host = this.resolveHost();
    if (!host) throw new BadGatewayException('camera address not configured');
    const { path: safePath } = await this.resolveEffectivePath(host, rawPath);
    const rtspUrl = this.buildRtspUrlFor(host, safePath);

    this.stopActive();
    await this.novatek.setLiveViewActive(host, true, 2_000);

    const codecArgs = transcode
      ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p']
      : ['-c:v', 'copy'];
    const proc = spawn(
      ffmpeg,
      [
        '-loglevel', 'error',
        '-rtsp_transport', 'tcp',
        '-rw_timeout', '10000000',
        '-i', rtspUrl,
        '-an',
        ...codecArgs,
        '-f', 'mp4',
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );

    this.activeProc = proc;
    this.activeHost = host;
    this.activeTimer = setTimeout(() => {
      if (this.activeProc === proc) this.stopActive();
    }, MAX_STREAM_LIFETIME_MS);
    this.activeTimer.unref();

    const cleanup = () => {
      if (this.activeProc === proc) this.stopActive();
      else if (!proc.killed) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }
    };
    proc.once('error', () => cleanup());
    return { proc, cleanup };
  }

  private grabFrameOnce(ffmpeg: string, rtspUrl: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const proc = spawn(
        ffmpeg,
        [
          '-loglevel', 'error',
          '-rtsp_transport', 'tcp',
          '-rw_timeout', '5000000',
          '-i', rtspUrl,
          '-frames:v', '1',
          '-vf', 'scale=960:-2',
          '-f', 'image2',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      );
      const chunks: Buffer[] = [];
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        proc.kill('SIGKILL');
        settled = true;
        reject(new BadGatewayException('viewfinder frame timed out'));
      }, 6_000);
      timer.unref();
      proc.stdout.on('data', (c: Buffer) => chunks.push(c));
      proc.once('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new BadGatewayException('failed to start ffmpeg viewfinder'));
      });
      proc.once('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const buf = Buffer.concat(chunks);
        if (code !== 0 || buf.length === 0) reject(new BadGatewayException('camera RTSP frame unavailable'));
        else resolve(buf);
      });
    });
  }

  async grabFrame(rawPath: string | undefined): Promise<Buffer> {
    const ffmpeg = resolveMediaBinary('ffmpeg');
    if (!ffmpeg) throw new BadGatewayException('ffmpeg binary unavailable');
    const candidates = this.resolveCandidates();
    if (candidates.length === 0) throw new BadGatewayException('camera address not configured');

    let lastErr: unknown;
    for (const host of candidates) {
      const { path: safePath } = await this.resolveEffectivePath(host, rawPath);
      try {
        return await this.grabFrameOnce(ffmpeg, this.buildRtspUrlFor(host, safePath));
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new BadGatewayException('camera RTSP frame unavailable');
  }
}
