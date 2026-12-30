import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { Injectable } from '@nestjs/common';
import type { DetectedEncodersDto, ExportEncoderPref, ExportPresetId } from '@viofosync/shared';
import { resolveMediaBinary } from '../common/media-binary.js';

export function detectDriRenderNode(): string {
  const envNode = process.env.DRI_RENDER_NODE?.trim();
  if (envNode) return envNode;
  try {
    const nodes = fs
      .readdirSync('/dev/dri')
      .filter((n) => n.startsWith('renderD'))
      .sort();
    if (nodes.length > 0) return `/dev/dri/${nodes[0]}`;
  } catch {
    // No /dev/dri on macOS / non-GPU hosts
  }
  return '/dev/dri/renderD128';
}

export interface SelectedEncoderArgs {
  encoder: string;
  preInputArgs: string[];
  filterSuffix?: string;
  codecArgs: string[];
  audioArgs: string[];
}

function buildProbeCandidates(driNode: string): ReadonlyArray<{ name: string; extraArgs: string[]; preArgs?: string[]; vf?: string }> {
  return [
    { name: 'h264_qsv', vf: 'format=nv12', extraArgs: ['-global_quality', '23'] },
    { name: 'hevc_qsv', vf: 'format=nv12', extraArgs: ['-global_quality', '24'] },
    {
      name: 'h264_vaapi',
      preArgs: ['-vaapi_device', driNode],
      vf: 'format=nv12,hwupload',
      extraArgs: ['-rc_mode', 'CQP', '-qp', '24'],
    },
    {
      name: 'hevc_vaapi',
      preArgs: ['-vaapi_device', driNode],
      vf: 'format=nv12,hwupload',
      extraArgs: ['-rc_mode', 'CQP', '-qp', '25'],
    },
    { name: 'h264_nvenc', extraArgs: ['-preset', 'p5', '-cq', '23'] },
    { name: 'hevc_nvenc', extraArgs: ['-preset', 'p5', '-cq', '24'] },
    { name: 'h264_videotoolbox', extraArgs: ['-q:v', '65'] },
    { name: 'hevc_videotoolbox', extraArgs: ['-q:v', '65', '-tag:v', 'hvc1'] },
    { name: 'libx264', extraArgs: ['-preset', 'ultrafast', '-crf', '23'] },
    { name: 'libx265', extraArgs: ['-preset', 'ultrafast', '-crf', '24'] },
    { name: 'libsvtav1', extraArgs: ['-crf', '35', '-preset', '10'] },
    { name: 'libvpx-vp9', extraArgs: ['-crf', '34', '-b:v', '0', '-deadline', 'realtime'] },
    { name: 'libwebp', extraArgs: ['-q:v', '70', '-frames:v', '1'] },
  ];
}

const AUTO_ORDER: readonly ExportEncoderPref[] = ['qsv', 'vaapi', 'nvenc', 'videotoolbox', 'software'];

function encoderNameForFamily(family: 'h264' | 'hevc', pref: ExportEncoderPref): string {
  if (pref === 'software') return family === 'hevc' ? 'libx265' : 'libx264';
  return `${family}_${pref}`;
}

function pickEncoderName(
  family: 'h264' | 'hevc' | 'webm',
  pref: ExportEncoderPref,
  available: ReadonlySet<string>,
): string {
  if (family === 'webm') {
    return available.has('libsvtav1') ? 'libsvtav1' : 'libvpx-vp9';
  }
  const order: ExportEncoderPref[] = pref === 'auto' ? [...AUTO_ORDER] : [pref, 'software'];
  for (const cand of order) {
    const name = encoderNameForFamily(family, cand);
    if (available.has(name)) return name;
  }
  return family === 'hevc' ? 'libx265' : 'libx264';
}

function bitrateArgs(targetVideoBps: number): string[] {
  const maxrate = Math.round(targetVideoBps * 1.25);
  return ['-b:v', String(targetVideoBps), '-maxrate', String(maxrate), '-bufsize', String(targetVideoBps * 2)];
}

function codecArgsForEncoder(encoder: string, targetVideoBps?: number): string[] {
  const isHevc = encoder.includes('hevc') || encoder === 'libx265';
  const hevcTag = isHevc ? ['-tag:v', 'hvc1'] : [];
  if (targetVideoBps && targetVideoBps > 0) {
    if (encoder === 'libx264' || encoder === 'libx265') {
      return ['-c:v', encoder, '-preset', 'fast', ...bitrateArgs(targetVideoBps), '-pix_fmt', 'yuv420p', ...hevcTag];
    }
    return ['-c:v', encoder, ...bitrateArgs(targetVideoBps), ...hevcTag];
  }
  switch (encoder) {
    case 'h264_qsv':
      return ['-c:v', encoder, '-global_quality', '23'];
    case 'hevc_qsv':
      return ['-c:v', encoder, '-global_quality', '24', '-tag:v', 'hvc1'];
    case 'h264_vaapi':
      return ['-c:v', encoder, '-rc_mode', 'CQP', '-qp', '24'];
    case 'hevc_vaapi':
      return ['-c:v', encoder, '-rc_mode', 'CQP', '-qp', '25', '-tag:v', 'hvc1'];
    case 'h264_nvenc':
      return ['-c:v', encoder, '-preset', 'p5', '-cq', '23'];
    case 'hevc_nvenc':
      return ['-c:v', encoder, '-preset', 'p5', '-cq', '24', '-tag:v', 'hvc1'];
    case 'h264_videotoolbox':
      return ['-c:v', encoder, '-q:v', '65'];
    case 'hevc_videotoolbox':
      return ['-c:v', encoder, '-q:v', '65', '-tag:v', 'hvc1'];
    case 'libx265':
      return ['-c:v', 'libx265', '-preset', 'fast', '-crf', '24', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'];
    case 'libsvtav1':
      return ['-c:v', 'libsvtav1', '-crf', '32', '-preset', '6', '-pix_fmt', 'yuv420p'];
    case 'libvpx-vp9':
      return ['-c:v', 'libvpx-vp9', '-crf', '34', '-b:v', '0', '-pix_fmt', 'yuv420p'];
    default:
      return ['-c:v', 'libx264', '-preset', 'fast', '-crf', '23', '-pix_fmt', 'yuv420p'];
  }
}

export function selectVideoEncoderArgs(
  preset: ExportPresetId,
  pref: ExportEncoderPref,
  available: ReadonlySet<string>,
  targetVideoBps?: number,
): SelectedEncoderArgs {
  if (preset === 'loop_webp') {
    return { encoder: 'libwebp', preInputArgs: [], codecArgs: ['-c:v', 'libwebp', '-q:v', '70', '-loop', '0'], audioArgs: ['-an'] };
  }
  if (preset === 'loop_gif') {
    return { encoder: 'gif', preInputArgs: [], codecArgs: ['-f', 'gif'], audioArgs: ['-an'] };
  }
  if (preset === 'snapshot_3ch_png') {
    return { encoder: 'png', preInputArgs: [], codecArgs: ['-frames:v', '1', '-f', 'image2'], audioArgs: ['-an'] };
  }
  const family = preset === 'mp4_hevc_4k' ? 'hevc' : preset === 'webm_av1' ? 'webm' : 'h264';
  const encoder = pickEncoderName(family, pref, available);
  const isVaapi = encoder.endsWith('_vaapi');
  const isQsv = encoder.endsWith('_qsv');
  const isSocial = preset === 'social_25mb' || preset === 'social_50mb';
  const audioArgs =
    family === 'webm'
      ? ['-c:a', 'libopus', '-b:a', '96k']
      : ['-c:a', 'aac', '-b:a', family === 'hevc' ? '160k' : isSocial ? '96k' : '128k'];
  const driNode = isVaapi ? detectDriRenderNode() : '';
  return {
    encoder,
    preInputArgs: isVaapi ? ['-vaapi_device', driNode] : [],
    filterSuffix: isVaapi ? 'format=nv12,hwupload' : isQsv ? 'format=nv12' : undefined,
    codecArgs: codecArgsForEncoder(encoder, targetVideoBps),
    audioArgs,
  };
}

function runQuick(bin: string, args: readonly string[], timeoutMs = 8_000): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let done = false;
    const timer = setTimeout(() => {
      if (!done) proc.kill('SIGKILL');
    }, timeoutMs);
    timer.unref();
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.once('error', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout: '' });
    });
    proc.once('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

@Injectable()
export class EncoderProbeService {
  private cached: DetectedEncodersDto | null = null;

  async probe(force = false): Promise<DetectedEncodersDto> {
    if (this.cached && !force) return this.cached;
    const ffmpeg = resolveMediaBinary('ffmpeg');
    const ffprobe = resolveMediaBinary('ffprobe');
    if (!ffmpeg) {
      this.cached = {
        ffmpeg_available: false,
        ffprobe_available: Boolean(ffprobe),
        encoders: [],
        has_drawtext: false,
        has_ass: false,
        preferred_h264: 'libx264',
        preferred_hevc: 'libx265',
        preferred_webm: 'libvpx-vp9',
      };
      return this.cached;
    }

    const available: string[] = [];
    const candidates = buildProbeCandidates(detectDriRenderNode());
    for (const c of candidates) {
      const args = [
        '-loglevel', 'error',
        ...(c.preArgs ?? []),
        '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=0.1:r=10',
        ...(c.vf ? ['-vf', c.vf] : []),
        '-c:v', c.name, ...c.extraArgs,
        '-f', 'null', '-',
      ];
      const res = await runQuick(ffmpeg, args, 8_000);
      if (res.code === 0) available.push(c.name);
    }

    const filtersRes = await runQuick(ffmpeg, ['-hide_banner', '-filters'], 5_000);
    const set = new Set(available);
    this.cached = {
      ffmpeg_available: true,
      ffprobe_available: Boolean(ffprobe),
      encoders: available,
      has_drawtext: /\bdrawtext\b/.test(filtersRes.stdout),
      has_ass: /\bass\b/.test(filtersRes.stdout),
      preferred_h264: pickEncoderName('h264', 'auto', set),
      preferred_hevc: pickEncoderName('hevc', 'auto', set),
      preferred_webm: pickEncoderName('webm', 'auto', set),
    };
    return this.cached;
  }
}
