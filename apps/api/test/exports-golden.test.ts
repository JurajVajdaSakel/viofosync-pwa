import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDefaultProjectAst } from '@viofosync/shared';
import { selectVideoEncoderArgs } from '../src/exports/encoder-probe.service.js';
import { compileSegments } from '../src/exports/export-runner.js';
import {
  buildSha256SumsManifest,
  buildSrtSubtitles,
  buildTelemetryCsv,
  writeZipArchive,
} from '../src/exports/evidence-bundle.js';
import {
  buildExportFilterGraph,
  computeMaxCanvasSize,
} from '../src/exports/filtergraph-builder.js';
import { computeSizeTargetPlan } from '../src/exports/size-target.js';

describe('encoder selection golden commands', () => {
  it('selects QSV, VAAPI, NVENC, VideoToolbox (-q:v 65), software, and WebM AV1/VP9', () => {
    const qsv = selectVideoEncoderArgs('mp4_h264', 'qsv', new Set(['h264_qsv', 'libx264']));
    expect(qsv.encoder).toBe('h264_qsv');
    expect(qsv.codecArgs).toContain('-global_quality');

    const vaapi = selectVideoEncoderArgs('mp4_h264', 'vaapi', new Set(['h264_vaapi', 'libx264']));
    expect(vaapi.preInputArgs).toEqual(['-vaapi_device', '/dev/dri/renderD128']);
    expect(vaapi.filterSuffix).toBe('format=nv12,hwupload');

    const nvenc = selectVideoEncoderArgs('mp4_hevc_4k', 'nvenc', new Set(['hevc_nvenc', 'libx265']));
    expect(nvenc.encoder).toBe('hevc_nvenc');
    expect(nvenc.codecArgs).toContain('hvc1');

    const vt = selectVideoEncoderArgs('mp4_h264', 'videotoolbox', new Set(['h264_videotoolbox', 'libx264']));
    expect(vt.codecArgs).toEqual(['-c:v', 'h264_videotoolbox', '-q:v', '65']);

    const vtTargeted = selectVideoEncoderArgs('social_25mb', 'videotoolbox', new Set(['h264_videotoolbox']), 1_500_000);
    expect(vtTargeted.codecArgs).toContain('-b:v');
    expect(vtTargeted.audioArgs).toContain('96k');

    const av1 = selectVideoEncoderArgs('webm_av1', 'auto', new Set(['libsvtav1', 'libvpx-vp9']));
    expect(av1.encoder).toBe('libsvtav1');
    expect(av1.audioArgs).toEqual(['-c:a', 'libopus', '-b:a', '96k']);

    const vp9 = selectVideoEncoderArgs('webm_av1', 'auto', new Set(['libvpx-vp9']));
    expect(vp9.encoder).toBe('libvpx-vp9');
  });
});

describe('size-target bitrate & resolution step-down', () => {
  it('calculates <25MB and <50MB plans and steps down resolution for long clips', () => {
    const short25 = computeSizeTargetPlan(25 * 1024 * 1024, 30, 3840, 2160);
    expect(short25.width).toBe(1920);
    expect(short25.height).toBe(1080);
    expect(short25.videoBps).toBeGreaterThan(2_500_000);

    const med25 = computeSizeTargetPlan(25 * 1024 * 1024, 120, 3840, 2160);
    expect(med25.width).toBe(1280);
    expect(med25.height).toBe(720);

    const long25 = computeSizeTargetPlan(25 * 1024 * 1024, 300, 3840, 2160);
    expect(long25.width).toBe(960);
    expect(long25.height).toBe(540);
    expect(long25.videoBps).toBeGreaterThanOrEqual(400_000);
  });
});

describe('filtergraph max-resolution & multi-layout invariants', () => {
  it('probes max resolution across ALL pieces (720p first + 2160p second -> 3840x2160)', () => {
    const canvas = computeMaxCanvasSize('mp4_h264', [
      { width: 1280, height: 720, hasAudio: true },
      { width: 3840, height: 2160, hasAudio: true },
    ]);
    expect(canvas).toEqual({ width: 3840, height: 2160 });

    const vert = computeMaxCanvasSize('mp4_h264', [{ width: 3840, height: 2160, hasAudio: true }], undefined, 'vertical_9_16');
    expect(vert).toEqual({ width: 1080, height: 1920 });
  });

  it('builds single-pass filter_complex across layouts with BlurBox and concat', () => {
    const ast = createDefaultProjectAst(100, 120, 'front', 'rear');
    const graph = buildExportFilterGraph({
      preset: 'mp4_h264',
      canvasW: 1280,
      canvasH: 720,
      segments: [
        {
          segment: { ...ast.segments[0], id: 's1', startTs: 100, endTs: 110, layout: 'hero_split' },
          startOffsetS: 0,
          durationS: 10,
          pieces: [
            { channel: 'front', clipPath: '/a/f.mp4', offsetS: 0, durationS: 10, hasAudio: true },
            { channel: 'rear', clipPath: '/a/r.mp4', offsetS: 0, durationS: 10, hasAudio: false },
          ],
        },
        {
          segment: { ...ast.segments[0], id: 's2', startTs: 110, endTs: 120, layout: 'dual_pip', pipPosition: 'bottom_left' },
          startOffsetS: 10,
          durationS: 10,
          pieces: [
            { channel: 'front', clipPath: '/a/f.mp4', offsetS: 10, durationS: 10, hasAudio: true },
            { channel: 'rear', clipPath: '/a/r.mp4', offsetS: 10, durationS: 10, hasAudio: false },
          ],
        },
      ],
      blurBoxes: [{ id: 'b1', channel: 'front', x: 0.2, y: 0.2, w: 0.2, h: 0.2, startTs: 102, endTs: 108, strength: 16 }],
    });

    expect(graph.filterComplex).toContain('boxblur=');
    expect(graph.filterComplex).toContain('xstack=');
    expect(graph.filterComplex).toContain('overlay=');
    expect(graph.filterComplex).toContain('concat=n=2:v=1:a=0[vbase]');
    expect(graph.videoMapLabel).toBe('vbase');
  });
});

describe('evidence bundle SRT, CSV, SHA-256 & PKZIP', () => {
  it('formats SRT subtitles, CSV, SHA256SUMS manifest, and valid PKZIP structure', () => {
    const pts = [
      { ts: 1000, lat: 43.65, lon: -79.38, speedMps: 15, bearing: 90 },
      { ts: 1001, lat: 43.6502, lon: -79.3798, speedMps: 18, bearing: 91 },
    ];
    const srt = buildSrtSubtitles(pts, 1000, 1002, 'km');
    expect(srt).toContain('00:00:00,000 --> 00:00:01,000');
    expect(srt).toContain('54 km/h');

    const csv = buildTelemetryCsv(pts, 1000, 1002);
    expect(csv).toContain('timestamp_unix,iso_utc,lat,lon,speed_mps,speed_kmh,bearing');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'viofo-zip-test-'));
    try {
      const f1 = path.join(dir, 'video.mp4');
      const f2 = path.join(dir, 'telemetry.srt');
      fs.writeFileSync(f1, Buffer.from('FAKE_MP4_BYTES_123456'));
      fs.writeFileSync(f2, srt);
      const manifest = buildSha256SumsManifest([{ name: 'video.mp4', filePath: f1 }, { name: 'telemetry.srt', filePath: f2 }]);
      expect(manifest).toMatch(/^[a-f0-9]{64} {2}video\.mp4/m);

      const zipPath = path.join(dir, 'evidence.zip');
      writeZipArchive(zipPath, [
        { name: 'video.mp4', filePath: f1 },
        { name: 'telemetry.srt', filePath: f2 },
        { name: 'SHA256SUMS.txt', content: Buffer.from(manifest) },
      ]);
      const zipBuf = fs.readFileSync(zipPath);
      expect(zipBuf.readUInt32LE(0)).toBe(0x04034b50); // Local file header signature
      expect(zipBuf.includes(Buffer.from('SHA256SUMS.txt'))).toBe(true);
      expect(zipBuf.includes(Buffer.from('video.mp4'))).toBe(true);
      expect(zipBuf.readUInt32LE(zipBuf.length - 22)).toBe(0x06054b50); // EOCD signature
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('multi-capture spanning segment compilation', () => {
  it('splits a 1030..1090 segment across two 60s captures totaling 60s', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'viofo-span-test-'));
    try {
      const f1 = path.join(dir, 'cap1.mp4');
      const f2 = path.join(dir, 'cap2.mp4');
      fs.writeFileSync(f1, 'a');
      fs.writeFileSync(f2, 'b');
      const ast = createDefaultProjectAst(1030, 1090, 'front', null);
      const slotBase = {
        basename: 'clip.mp4',
        camera: 'F',
        channel: 'front' as const,
        duration_s: 60,
        size_bytes: 1,
        event_kind: 'normal' as const,
        locked: false,
        has_gpx: false,
        has_thumb: false,
        has_filmstrip: false,
        has_proxy: false,
        has_waveform: false,
        anomalies: [],
      };
      const compiled = await compileSegments(null, {
        jobId: 1,
        preset: 'mp4_h264',
        encoderPref: 'software',
        inTs: 1030,
        outTs: 1090,
        project: ast,
        captures: [
          { key_ts: 1060, kind: 'normal', duration_s: 60, channels: ['front'], anomalies: [], slots: { front: { ...slotBase, id: 2, timestamp: 1060 } } },
          { key_ts: 1000, kind: 'normal', duration_s: 60, channels: ['front'], anomalies: [], slots: { front: { ...slotBase, id: 1, timestamp: 1000 } } },
        ],
        clipPathById: new Map([[1, f1], [2, f2]]),
        gpsPoints: [],
        anomalies: [],
        availableEncoders: new Set(['libx264']),
      });
      expect(compiled.segments).toHaveLength(2);
      expect(compiled.segments[0].durationS).toBe(30);
      expect(compiled.segments[0].pieces[0].offsetS).toBe(30);
      expect(compiled.segments[1].durationS).toBe(30);
      expect(compiled.segments[1].pieces[0].offsetS).toBe(0);
      expect(compiled.totalDurationS).toBe(60);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
