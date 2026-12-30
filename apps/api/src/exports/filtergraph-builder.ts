import { spawn } from 'node:child_process';
import type { BlurBox, CollageLayoutId, ExportPresetId, PipPosition, TimelineSegment } from '@viofosync/shared';
import type { SizeTargetPlan } from './size-target.js';
import { escapeFfmpegFilterPath } from './hud-subtitles.js';

export interface ClipStreamInfo {
  width: number;
  height: number;
  hasAudio: boolean;
}

export interface ExportSegmentPiece {
  channel: string;
  clipPath: string;
  offsetS: number;
  durationS: number;
  hasAudio: boolean;
}

export interface CompiledExportSegment {
  segment: TimelineSegment;
  startOffsetS: number;
  durationS: number;
  pieces: ExportSegmentPiece[];
}

export interface ExportFilterGraphSpec {
  preset: ExportPresetId;
  canvasW: number;
  canvasH: number;
  segments: CompiledExportSegment[];
  blurBoxes: readonly BlurBox[];
  filterSuffix?: string;
  hudAssPath?: string;
}

export interface BuiltFilterGraph {
  inputArgs: string[];
  filterComplex: string;
  videoMapLabel: string;
}

function toEven(v: number): number {
  return Math.max(2, Math.floor(v / 2) * 2);
}

export function probeClipStreamInfo(ffprobeBin: string, clipPath: string): Promise<ClipStreamInfo> {
  return new Promise((resolve) => {
    const proc = spawn(ffprobeBin, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-of', 'json', clipPath], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.once('error', () => resolve({ width: 1920, height: 1080, hasAudio: false }));
    proc.once('close', () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
        };
        const vid = parsed.streams?.find((s) => s.codec_type === 'video');
        const hasAudio = Boolean(parsed.streams?.some((s) => s.codec_type === 'audio'));
        resolve({ width: toEven(vid?.width ?? 1920), height: toEven(vid?.height ?? 1080), hasAudio });
      } catch {
        resolve({ width: 1920, height: 1080, hasAudio: false });
      }
    });
  });
}

/**
 * Probes MAX resolution across ALL included clips (never just pieces[0]) so
 * starting on a 1080p rear clip never silently downscales a 4K front timeline.
 */
export function computeMaxCanvasSize(
  preset: ExportPresetId,
  infos: readonly ClipStreamInfo[],
  sizePlan?: SizeTargetPlan,
  layout?: CollageLayoutId,
): { width: number; height: number } {
  if (sizePlan) return { width: sizePlan.width, height: sizePlan.height };
  if (preset === 'loop_webp') return { width: 640, height: 360 };
  if (preset === 'loop_gif') return { width: 540, height: 304 };
  if (layout === 'vertical_9_16') return { width: 1080, height: 1920 };
  let maxW = 0;
  let maxH = 0;
  for (const info of infos) {
    if (info.width > maxW) maxW = info.width;
    if (info.height > maxH) maxH = info.height;
  }
  return { width: toEven(maxW || 1920), height: toEven(maxH || 1080) };
}

function fitFilter(w: number, h: number): string {
  return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
}

function pipOverlayCoords(pos: PipPosition | undefined, pad: number, stackIndex: number, insetH: number): string {
  const dy = stackIndex * (insetH + 12);
  if (pos === 'top_left') return `${pad}:${pad + dy}`;
  if (pos === 'bottom_left') return `${pad}:H-h-${pad + dy}`;
  if (pos === 'bottom_right') return `W-w-${pad}:H-h-${pad + dy}`;
  return `W-w-${pad}:${pad + dy}`;
}

function applyBlurBoxes(
  inLabel: string,
  outLabel: string,
  boxes: readonly BlurBox[],
  segStartTs: number,
  segEndTs: number,
  w: number,
  h: number,
  filters: string[],
  tag: string,
): void {
  const active = boxes.filter((b) => b.endTs > segStartTs && b.startTs < segEndTs);
  if (active.length === 0) {
    filters.push(`[${inLabel}]null[${outLabel}]`);
    return;
  }
  let cur = inLabel;
  active.forEach((b, idx) => {
    const bx = toEven(b.x * w);
    const by = toEven(b.y * h);
    const bw = Math.max(4, toEven(Math.min(w - bx, b.w * w)));
    const bh = Math.max(4, toEven(Math.min(h - by, b.h * h)));
    const t0 = Math.max(0, b.startTs - segStartTs).toFixed(2);
    const t1 = Math.max(0.05, Math.min(segEndTs - segStartTs, b.endTs - segStartTs)).toFixed(2);
    const radius = Math.max(2, Math.min(20, Math.round(b.strength / 2)));
    const mainL = `${tag}_bm${idx}`;
    const cropL = `${tag}_bc${idx}`;
    const blurL = `${tag}_bb${idx}`;
    const nextL = idx === active.length - 1 ? outLabel : `${tag}_bo${idx}`;
    filters.push(`[${cur}]split=2[${mainL}][${cropL}]`);
    filters.push(`[${cropL}]crop=${bw}:${bh}:${bx}:${by},boxblur=${radius}:2[${blurL}]`);
    filters.push(`[${mainL}][${blurL}]overlay=${bx}:${by}:enable='between(t,${t0},${t1})'[${nextL}]`);
    cur = nextL;
  });
}

function layoutCellSizes(layout: CollageLayoutId, count: number, cw: number, ch: number): Array<{ w: number; h: number }> {
  if (count <= 1) return [{ w: cw, h: ch }];
  if (layout === 'vertical_9_16') {
    const rowH = toEven(ch / count);
    return Array.from({ length: count }, (_, i) => ({
      w: cw,
      h: i === count - 1 ? toEven(ch - rowH * (count - 1)) : rowH,
    }));
  }
  if (layout === 'hero_split') {
    const topH = toEven(ch * 0.6);
    const botH = toEven(ch - topH);
    if (count === 2) return [{ w: cw, h: topH }, { w: cw, h: botH }];
    return [{ w: cw, h: topH }, { w: toEven(cw / 2), h: botH }, { w: toEven(cw / 2), h: botH }];
  }
  if (layout === 'cinema_asymmetric') {
    const leftW = toEven(cw * 0.66);
    const rightW = toEven(cw - leftW);
    if (count === 2) return [{ w: leftW, h: ch }, { w: rightW, h: ch }];
    return [{ w: leftW, h: ch }, { w: rightW, h: toEven(ch / 2) }, { w: rightW, h: toEven(ch / 2) }];
  }
  const halfW = toEven(cw / 2);
  const halfH = toEven(ch / 2);
  if (count === 2) return [{ w: halfW, h: ch }, { w: halfW, h: ch }];
  return [{ w: halfW, h: halfH }, { w: halfW, h: halfH }, { w: halfW, h: halfH }];
}

function composePipOverlay(
  seg: TimelineSegment,
  labels: readonly string[],
  outLabel: string,
  cw: number,
  ch: number,
  filters: string[],
): void {
  const insetW = toEven(cw * (seg.pipScale ?? 0.26));
  const insetH = toEven(ch * (seg.pipScale ?? 0.26));
  let cur = labels[0];
  for (let i = 1; i < labels.length; i++) {
    const pipL = `${outLabel}_pip${i}`;
    const next = i === labels.length - 1 ? outLabel : `${outLabel}_ov${i}`;
    const alpha = seg.pipOpacity !== undefined && seg.pipOpacity < 1 ? `,format=rgba,colorchannelmixer=aa=${seg.pipOpacity.toFixed(2)}` : '';
    const coords = pipOverlayCoords(seg.pipPosition, 16, i - 1, insetH);
    filters.push(`[${labels[i]}]${fitFilter(insetW, insetH)}${alpha}[${pipL}]`);
    filters.push(`[${cur}][${pipL}]overlay=${coords}[${next}]`);
    cur = next;
  }
}

function xstackLayoutString(layout: CollageLayoutId, count: number, cw: number, ch: number): { layoutStr: string; fill?: string } {
  if (layout === 'vertical_9_16') {
    return { layoutStr: Array.from({ length: count }, (_, i) => `0_${i * toEven(ch / count)}`).join('|') };
  }
  if (layout === 'hero_split') {
    const topH = toEven(ch * 0.6);
    return { layoutStr: count === 2 ? `0_0|0_${topH}` : `0_0|0_${topH}|${toEven(cw / 2)}_${topH}` };
  }
  if (layout === 'cinema_asymmetric') {
    const lw = toEven(cw * 0.66);
    return { layoutStr: count === 2 ? `0_0|${lw}_0` : `0_0|${lw}_0|${lw}_${toEven(ch / 2)}` };
  }
  const hw = toEven(cw / 2);
  const hh = toEven(ch / 2);
  return { layoutStr: count === 2 ? `0_0|${hw}_0` : `0_0|${hw}_0|0_${hh}`, fill: ':fill=black' };
}

function composeSegmentLayout(
  seg: TimelineSegment,
  labels: readonly string[],
  outLabel: string,
  cw: number,
  ch: number,
  filters: string[],
): void {
  if (labels.length === 1) {
    filters.push(`[${labels[0]}]null[${outLabel}]`);
    return;
  }
  if (seg.layout === 'dual_pip') {
    composePipOverlay(seg, labels, outLabel, cw, ch, filters);
    return;
  }
  const spec = xstackLayoutString(seg.layout, labels.length, cw, ch);
  filters.push(`${labels.map((l) => `[${l}]`).join('')}xstack=inputs=${labels.length}:layout=${spec.layoutStr}${spec.fill ?? ''}[${outLabel}]`);
}

function appendPresetTail(
  preset: ExportPresetId,
  inLabel: string,
  filterSuffix: string | undefined,
  filters: string[],
): string {
  if (preset === 'loop_gif') {
    filters.push(`[${inLabel}]fps=12,scale=540:-2:flags=lanczos,split[gs0][gs1]`);
    filters.push(`[gs0]palettegen=stats_mode=diff[gp]`);
    filters.push(`[gs1][gp]paletteuse=dither=bayer[vout]`);
    return 'vout';
  }
  if (preset === 'loop_webp') {
    filters.push(`[${inLabel}]fps=12,scale=640:-2[vout]`);
    return 'vout';
  }
  if (filterSuffix) {
    filters.push(`[${inLabel}]${filterSuffix}[vout]`);
    return 'vout';
  }
  return inLabel;
}

export function buildExportFilterGraph(spec: ExportFilterGraphSpec): BuiltFilterGraph {
  const inputArgs: string[] = [];
  const filters: string[] = [];
  const segLabels: string[] = [];
  let inputIdx = 0;

  spec.segments.forEach((compiled, sIdx) => {
    const seg = compiled.segment;
    const rank = (ch: string) => (ch === seg.mainChannel ? 0 : ch === seg.pipChannel ? 1 : 2);
    const ordered = [...compiled.pieces].sort((a, b) => rank(a.channel) - rank(b.channel)).slice(0, 3);
    const cellSizes = seg.layout === 'dual_pip'
      ? [{ w: spec.canvasW, h: spec.canvasH }, ...ordered.slice(1).map(() => ({ w: spec.canvasW, h: spec.canvasH }))]
      : layoutCellSizes(seg.layout, ordered.length, spec.canvasW, spec.canvasH);
    const pieceLabels: string[] = [];

    ordered.forEach((p, pIdx) => {
      inputArgs.push('-ss', p.offsetS.toFixed(3), '-t', p.durationS.toFixed(3), '-i', p.clipPath);
      const sz = cellSizes[pIdx] ?? { w: spec.canvasW, h: spec.canvasH };
      const scaledL = `s${sIdx}_p${pIdx}`;
      const blurredL = `s${sIdx}_b${pIdx}`;
      filters.push(`[${inputIdx}:v]${fitFilter(sz.w, sz.h)},setpts=PTS-STARTPTS[${scaledL}]`);
      const chBoxes = spec.blurBoxes.filter((b) => b.channel === p.channel);
      applyBlurBoxes(scaledL, blurredL, chBoxes, seg.startTs, seg.endTs, sz.w, sz.h, filters, `s${sIdx}p${pIdx}`);
      pieceLabels.push(blurredL);
      inputIdx += 1;
    });

    const segOut = `seg${sIdx}`;
    composeSegmentLayout(seg, pieceLabels, segOut, spec.canvasW, spec.canvasH, filters);
    if (spec.segments.length > 1) {
      const normOut = `segn${sIdx}`;
      filters.push(`[${segOut}]${fitFilter(spec.canvasW, spec.canvasH)},format=yuv420p[${normOut}]`);
      segLabels.push(normOut);
    } else {
      segLabels.push(segOut);
    }
  });

  let baseLabel = segLabels[0];
  if (segLabels.length > 1) {
    baseLabel = 'vbase';
    filters.push(`${segLabels.map((l) => `[${l}]`).join('')}concat=n=${segLabels.length}:v=1:a=0[${baseLabel}]`);
  }
  if (spec.hudAssPath) {
    filters.push(`[${baseLabel}]ass='${escapeFfmpegFilterPath(spec.hudAssPath)}'[vhud]`);
    baseLabel = 'vhud';
  }
  const videoMapLabel = appendPresetTail(spec.preset, baseLabel, spec.filterSuffix, filters);
  return { inputArgs, filterComplex: filters.join(';'), videoMapLabel };
}

export function buildSnapshotArgs(pieces: readonly ExportSegmentPiece[], outPngPath: string): string[] {
  const inputArgs: string[] = [];
  const filters: string[] = [];
  pieces.slice(0, 3).forEach((p, idx) => {
    inputArgs.push('-ss', p.offsetS.toFixed(3), '-i', p.clipPath);
    filters.push(`[${idx}:v]${fitFilter(960, 540)}[sn${idx}]`);
  });
  const count = Math.min(3, pieces.length);
  if (count === 1) filters.push('[sn0]null[snout]');
  else filters.push(`${Array.from({ length: count }, (_, i) => `[sn${i}]`).join('')}hstack=inputs=${count}[snout]`);
  return ['-loglevel', 'error', '-y', ...inputArgs, '-filter_complex', filters.join(';'), '-map', '[snout]', '-frames:v', '1', outPngPath];
}

export function buildPcmAudioArgs(segments: readonly CompiledExportSegment[], outWavPath: string): string[] {
  const inputArgs: string[] = [];
  const filters: string[] = [];
  const aLabels: string[] = [];
  segments.forEach((seg, idx) => {
    const dur = seg.durationS.toFixed(3);
    const primary = seg.pieces.find((p) => p.channel === seg.segment.mainChannel) ?? seg.pieces[0];
    if (!seg.segment.muted && primary && primary.hasAudio) {
      inputArgs.push('-ss', primary.offsetS.toFixed(3), '-t', dur, '-i', primary.clipPath);
      filters.push(`[${idx}:a]aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo,apad=whole_dur=${dur},atrim=0:${dur},asetpts=PTS-STARTPTS[a${idx}]`);
    } else {
      inputArgs.push('-f', 'lavfi', '-t', dur, '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
      filters.push(`[${idx}:a]aformat=sample_fmts=s16:channel_layouts=stereo,atrim=0:${dur},asetpts=PTS-STARTPTS[a${idx}]`);
    }
    aLabels.push(`[a${idx}]`);
  });
  filters.push(`${aLabels.join('')}concat=n=${aLabels.length}:v=0:a=1[aout]`);
  return ['-loglevel', 'error', '-y', ...inputArgs, '-filter_complex', filters.join(';'), '-map', '[aout]', '-c:a', 'pcm_s16le', outWavPath];
}
