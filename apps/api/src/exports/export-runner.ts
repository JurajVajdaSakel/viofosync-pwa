import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  getExportPresetSpec,
  type ArchiveCaptureGroupDto,
  type ClipAnomalyDto,
  type EditorProjectAst,
  type ExportEncoderPref,
  type ExportPresetId,
} from '@viofosync/shared';
import { generateGpx, type GpsPoint } from '../gps/mp4-gps.js';
import { selectVideoEncoderArgs } from './encoder-probe.service.js';
import {
  buildEvidenceGeoJson,
  buildSha256SumsManifest,
  buildSrtSubtitles,
  buildTelemetryCsv,
  writeZipArchive,
} from './evidence-bundle.js';
import {
  buildExportFilterGraph,
  buildPcmAudioArgs,
  buildSnapshotArgs,
  computeMaxCanvasSize,
  probeClipStreamInfo,
  type ClipStreamInfo,
  type CompiledExportSegment,
  type ExportSegmentPiece,
} from './filtergraph-builder.js';
import { buildHudAssSubtitles } from './hud-subtitles.js';
import { computeSizeTargetPlan } from './size-target.js';

export interface ResolvedExportSource {
  jobId: number;
  preset: ExportPresetId;
  encoderPref: ExportEncoderPref;
  inTs: number;
  outTs: number;
  project: EditorProjectAst;
  captures: ArchiveCaptureGroupDto[];
  clipPathById: Map<number, string>;
  gpsPoints: GpsPoint[];
  anomalies: ClipAnomalyDto[];
  availableEncoders: ReadonlySet<string>;
  hasAss?: boolean;
}

export interface RunProgressCallbacks {
  onSpawn: (proc: ChildProcess, tempFiles: string[]) => void;
  onProgress: (progress: number, phase: string) => void;
  onEncoder: (encoder: string) => void;
}

export function safeUnlinkFile(target: string): void {
  try {
    if (fs.existsSync(target)) fs.unlinkSync(target);
  } catch {
    // Non-fatal
  }
}

export async function compileSegments(
  ffprobe: string | null,
  source: ResolvedExportSource,
): Promise<{ segments: CompiledExportSegment[]; streamInfos: ClipStreamInfo[]; totalDurationS: number }> {
  const infoCache = new Map<string, ClipStreamInfo>();
  const getInfo = async (clipPath: string): Promise<ClipStreamInfo> => {
    const cached = infoCache.get(clipPath);
    if (cached) return cached;
    const info = ffprobe ? await probeClipStreamInfo(ffprobe, clipPath) : { width: 1920, height: 1080, hasAudio: false };
    infoCache.set(clipPath, info);
    return info;
  };

  const segments: CompiledExportSegment[] = [];
  let cursorOffset = 0;

  for (const seg of source.project.segments) {
    const overlap = source.captures
      .filter((c) => c.key_ts + c.duration_s > seg.startTs && c.key_ts < seg.endTs)
      .sort((a, b) => a.key_ts - b.key_ts);
    for (let cIdx = 0; cIdx < overlap.length; cIdx++) {
      const cap = overlap[cIdx];
      const nextCapStart = overlap[cIdx + 1]?.key_ts;
      const capEnd =
        nextCapStart !== undefined ? Math.min(cap.key_ts + cap.duration_s, nextCapStart) : cap.key_ts + cap.duration_s;
      const subStart = Math.max(seg.startTs, cap.key_ts);
      const subEnd = Math.min(seg.endTs, capEnd);
      if (subEnd - subStart < 0.1) continue;
      const subDur = subEnd - subStart;
      const offsetS = Math.max(0, subStart - cap.key_ts);
      const pieces: ExportSegmentPiece[] = [];
      for (const [ch, slot] of Object.entries(cap.slots)) {
        if (!slot) continue;
        const clipPath = source.clipPathById.get(slot.id);
        if (!clipPath || !fs.existsSync(clipPath)) continue;
        const info = await getInfo(clipPath);
        pieces.push({ channel: ch, clipPath, offsetS, durationS: subDur, hasAudio: info.hasAudio });
      }
      if (pieces.length === 0) continue;
      segments.push({
        segment: { ...seg, startTs: subStart, endTs: subEnd },
        startOffsetS: cursorOffset,
        durationS: subDur,
        pieces,
      });
      cursorOffset += subDur;
    }
  }

  return { segments, streamInfos: [...infoCache.values()], totalDurationS: Math.max(0.25, cursorOffset) };
}

function runFfmpegWithProgress(
  ffmpeg: string,
  args: readonly string[],
  totalDurationS: number,
  phase: string,
  tempFiles: string[],
  cb: RunProgressCallbacks,
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(ffmpeg, [...args, '-progress', 'pipe:1', '-nostats'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    cb.onSpawn(proc, tempFiles);
    const errChunks: Buffer[] = [];
    let lastEmit = 0;
    let buf = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('out_time_us=') && !line.startsWith('out_time_ms=')) continue;
        const eqIdx = line.indexOf('=');
        const us = Number(line.slice(eqIdx + 1).trim());
        const now = Date.now();
        if (Number.isFinite(us) && us > 0 && now - lastEmit >= 250) {
          lastEmit = now;
          cb.onProgress(Math.max(0, Math.min(0.99, us / 1_000_000 / Math.max(0.25, totalDurationS))), phase);
        }
      }
    });
    proc.stderr.on('data', (c: Buffer) => errChunks.push(c));
    proc.once('error', (err) => resolve({ code: -1, stderr: err.message }));
    proc.once('close', (code) => resolve({ code: code ?? -1, stderr: Buffer.concat(errChunks).toString('utf8') }));
  });
}

function assertOutputFile(outPath: string, label: string, stderr: string, code: number): void {
  if (code !== 0 || !fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
    throw new Error(`${label} failed: ${stderr.slice(-400)}`);
  }
}

async function renderSnapshotPng(
  ffmpeg: string,
  pieces: ExportSegmentPiece[],
  outPath: string,
  cb: RunProgressCallbacks,
): Promise<string> {
  cb.onEncoder('png');
  const res = await runFfmpegWithProgress(ffmpeg, buildSnapshotArgs(pieces, outPath), 1, 'snapshot', [outPath], cb);
  assertOutputFile(outPath, 'Snapshot render', res.stderr, res.code);
  return 'png';
}

function buildFinalEncodeArgs(
  enc: ReturnType<typeof selectVideoEncoderArgs>,
  graph: ReturnType<typeof buildExportFilterGraph>,
  needsAudio: boolean,
  pcmPath: string,
  isMp4: boolean,
  outVideoPath: string,
): string[] {
  const inputCount = graph.inputArgs.filter((a) => a === '-i').length;
  return [
    '-loglevel', 'error', '-y',
    ...enc.preInputArgs,
    ...graph.inputArgs,
    ...(needsAudio ? ['-i', pcmPath] : []),
    '-filter_complex', graph.filterComplex,
    '-map', `[${graph.videoMapLabel}]`,
    ...(needsAudio ? ['-map', `${inputCount}:a`] : []),
    ...enc.codecArgs,
    ...(needsAudio ? enc.audioArgs : ['-an']),
    ...(isMp4 ? ['-movflags', '+faststart'] : []),
    outVideoPath,
  ];
}

export async function renderExportVideo(
  ffmpeg: string,
  source: ResolvedExportSource,
  compiled: { segments: CompiledExportSegment[]; streamInfos: ClipStreamInfo[]; totalDurationS: number },
  targetPreset: ExportPresetId,
  outVideoPath: string,
  tempDir: string,
  cb: RunProgressCallbacks,
): Promise<string> {
  if (targetPreset === 'snapshot_3ch_png') {
    return renderSnapshotPng(ffmpeg, compiled.segments[0].pieces, outVideoPath, cb);
  }

  const maxW = Math.max(2, ...compiled.streamInfos.map((i) => i.width));
  const maxH = Math.max(2, ...compiled.streamInfos.map((i) => i.height));
  const presetSpec = getExportPresetSpec(targetPreset);
  const sizePlan = presetSpec.target_bytes
    ? computeSizeTargetPlan(presetSpec.target_bytes, compiled.totalDurationS, maxW, maxH)
    : undefined;
  const canvas = computeMaxCanvasSize(targetPreset, compiled.streamInfos, sizePlan, compiled.segments[0]?.segment.layout);
  const enc = selectVideoEncoderArgs(targetPreset, source.encoderPref, source.availableEncoders, sizePlan?.videoBps);
  cb.onEncoder(enc.encoder);

  const needsAudio = targetPreset !== 'loop_gif' && targetPreset !== 'loop_webp';
  const pcmPath = path.join(tempDir, `${source.jobId}.part.wav`);
  let hudAssPath: string | undefined;
  const tempFiles = needsAudio ? [pcmPath, outVideoPath] : [outVideoPath];

  if (source.hasAss && source.project.hud.enabled) {
    const assContent = buildHudAssSubtitles({
      points: source.gpsPoints,
      segments: compiled.segments,
      hud: source.project.hud,
      canvasW: canvas.width,
      canvasH: canvas.height,
    });
    if (assContent) {
      hudAssPath = path.join(tempDir, `${source.jobId}.part.ass`);
      fs.writeFileSync(hudAssPath, assContent, 'utf8');
      tempFiles.push(hudAssPath);
    }
  }

  if (needsAudio) {
    cb.onProgress(0.02, 'audio_pcm');
    const pcmRes = await runFfmpegWithProgress(ffmpeg, buildPcmAudioArgs(compiled.segments, pcmPath), compiled.totalDurationS, 'audio_pcm', tempFiles, cb);
    assertOutputFile(pcmPath, 'Audio PCM extraction', pcmRes.stderr, pcmRes.code);
  }

  const graph = buildExportFilterGraph({
    preset: targetPreset,
    canvasW: canvas.width,
    canvasH: canvas.height,
    segments: compiled.segments,
    blurBoxes: source.project.blurBoxes,
    filterSuffix: enc.filterSuffix,
    hudAssPath,
  });

  cb.onProgress(0.05, 'encoding');
  const ffArgs = buildFinalEncodeArgs(enc, graph, needsAudio, pcmPath, presetSpec.ext === 'mp4', outVideoPath);
  const vidRes = await runFfmpegWithProgress(ffmpeg, ffArgs, compiled.totalDurationS, 'encoding', tempFiles, cb);
  safeUnlinkFile(pcmPath);
  if (hudAssPath) safeUnlinkFile(hudAssPath);
  assertOutputFile(outVideoPath, 'FFmpeg render', vidRes.stderr, vidRes.code);
  return enc.encoder;
}

export async function packageEvidenceZip(
  outZipPath: string,
  mp4Path: string,
  source: ResolvedExportSource,
  tempDir: string,
): Promise<void> {
  const gpxPath = path.join(tempDir, `${source.jobId}.part.gpx`);
  const srtPath = path.join(tempDir, `${source.jobId}.part.srt`);
  const geoPath = path.join(tempDir, `${source.jobId}.part.geojson`);
  const csvPath = path.join(tempDir, `${source.jobId}.part.csv`);
  const sumsPath = path.join(tempDir, `${source.jobId}.part.sums`);
  const slicePts = source.gpsPoints.filter((p) => p.ts >= source.inTs && p.ts <= source.outTs);

  fs.writeFileSync(gpxPath, generateGpx(slicePts));
  fs.writeFileSync(srtPath, buildSrtSubtitles(source.gpsPoints, source.inTs, source.outTs, source.project.hud.units));
  fs.writeFileSync(geoPath, buildEvidenceGeoJson(source.gpsPoints, source.anomalies, source.inTs, source.outTs));
  fs.writeFileSync(csvPath, buildTelemetryCsv(source.gpsPoints, source.inTs, source.outTs));

  const payloadFiles = [
    { name: 'video.mp4', filePath: mp4Path },
    { name: 'route.gpx', filePath: gpxPath },
    { name: 'telemetry.srt', filePath: srtPath },
    { name: 'route.geojson', filePath: geoPath },
    { name: 'telemetry.csv', filePath: csvPath },
  ];
  fs.writeFileSync(sumsPath, await buildSha256SumsManifest(payloadFiles));
  await writeZipArchive(outZipPath, [...payloadFiles, { name: 'SHA256SUMS.txt', filePath: sumsPath }]);

  for (const f of [mp4Path, gpxPath, srtPath, geoPath, csvPath, sumsPath]) safeUnlinkFile(f);
}
