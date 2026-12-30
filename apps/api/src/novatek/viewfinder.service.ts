import { spawn, type ChildProcess } from 'node:child_process';
import { BadGatewayException, BadRequestException, Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { CameraConnectionCoordinator } from '../cameras/coordinator.service.js';
import { SettingsService } from '../config/settings.service.js';
import { HubService } from '../hub/hub.service.js';
import { resolveMediaBinary } from '../common/media-binary.js';

const SAFE_RTSP_PATH_RE = /^[A-Za-z0-9._/-]{1,48}$/;
const MAX_STREAM_LIFETIME_MS = 300_000;

@Injectable()
export class ViewfinderService implements OnModuleDestroy {
  private activeProc: ChildProcess | null = null;
  private activeTimer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(CameraConnectionCoordinator) private readonly coordinator: CameraConnectionCoordinator,
    @Inject(HubService) private readonly hub: HubService,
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

  getStatus(rtspPath?: string) {
    const safePath = this.validateRtspPath(rtspPath);
    const host = this.resolveHost();
    const ffmpegAvailable = Boolean(resolveMediaBinary('ffmpeg'));
    return {
      available: Boolean(host && ffmpegAvailable),
      ffmpeg_available: ffmpegAvailable,
      host,
      rtsp_path: safePath,
    };
  }

  stopActive(): void {
    if (this.activeTimer) {
      clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
    if (this.activeProc && !this.activeProc.killed) {
      try {
        this.activeProc.kill('SIGKILL');
      } catch {
        // Ignore
      }
    }
    this.activeProc = null;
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

  openStream(rawPath: string | undefined, transcode: boolean): { proc: ChildProcess; cleanup: () => void } {
    const ffmpeg = resolveMediaBinary('ffmpeg');
    if (!ffmpeg) throw new BadGatewayException('ffmpeg binary unavailable');
    const safePath = this.validateRtspPath(rawPath);
    const host = this.resolveHost();
    if (!host) throw new BadGatewayException('camera address not configured');
    const rtspUrl = this.buildRtspUrlFor(host, safePath);

    this.stopActive();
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
    const safePath = this.validateRtspPath(rawPath);
    const candidates = this.resolveCandidates();
    if (candidates.length === 0) throw new BadGatewayException('camera address not configured');

    let lastErr: unknown;
    for (const host of candidates) {
      try {
        return await this.grabFrameOnce(ffmpeg, this.buildRtspUrlFor(host, safePath));
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new BadGatewayException('camera RTSP frame unavailable');
  }
}
