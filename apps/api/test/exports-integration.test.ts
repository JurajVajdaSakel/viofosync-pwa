import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createDefaultProjectAst } from '@viofosync/shared';
import { ArchiveService } from '../src/archive/archive.service.js';
import { DbService } from '../src/db/db.service.js';
import { EditorService } from '../src/editor/editor.service.js';
import { ExportsService } from '../src/exports/exports.service.js';
import { probeClipStreamInfo } from '../src/exports/filtergraph-builder.js';
import { createApp } from '../src/main.js';
import { resolveMediaBinary } from '../src/media/derive.service.js';
import { StorageService } from '../src/storage/storage.service.js';

const tmpDirs: string[] = [];
let activeApp: NestFastifyApplication | null = null;

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeClip(ffmpeg: string, outPath: string, size: string, freq = 440): void {
  execFileSync(
    ffmpeg,
    [
      '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', `testsrc=duration=3:size=${size}:rate=15`,
      '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=3`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '64k',
      outPath,
    ],
    { stdio: 'ignore' },
  );
}

afterEach(async () => {
  if (activeApp) {
    await activeApp.close();
    activeApp = null;
  }
  delete process.env.CONFIG_DIR;
  delete process.env.RECORDINGS;
  delete process.env.VIOFOSYNC_DISABLE_WORKERS;
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Exports engine real FFmpeg integration', () => {
  it('renders max-res MP4 (1280x720 even when Rear is 640x360), 3CH PNG plate, and SHA-256 Evidence ZIP', async () => {
    const ffmpeg = resolveMediaBinary('ffmpeg');
    const ffprobe = resolveMediaBinary('ffprobe');
    if (!ffmpeg || !ffprobe) return;

    const cfgDir = makeTmpDir('viofo-exp-cfg-');
    const recDir = makeTmpDir('viofo-exp-rec-');
    const dayDir = path.join(recDir, '2026-03-15');
    fs.mkdirSync(dayDir, { recursive: true });
    fs.writeFileSync(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({ WEB_PASSWORD_HASH: bcrypt.hashSync('export-pass-1', 4), RECORDINGS: recDir }),
    );

    const frontPath = path.join(dayDir, '2026_0315_140000_0001F.MP4');
    const rearPath = path.join(dayDir, '2026_0315_140000_0001R.MP4');
    makeClip(ffmpeg, frontPath, '1280x720', 440);
    makeClip(ffmpeg, rearPath, '640x360', 880);
    fs.writeFileSync(
      `${frontPath}.gpx`,
      '<?xml version="1.0"?><gpx><trk><trkseg><trkpt lat="43.6500" lon="-79.3800"><time>2026-03-15T14:00:00Z</time><speed>12</speed></trkpt><trkpt lat="43.6510" lon="-79.3790"><time>2026-03-15T14:00:03Z</time><speed>15</speed></trkpt></trkseg></trk></gpx>',
    );

    process.env.CONFIG_DIR = cfgDir;
    process.env.RECORDINGS = recDir;
    process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

    activeApp = await createApp();
    await activeApp.init();
    await activeApp.getHttpAdapter().getInstance().ready();

    const archive = activeApp.get(ArchiveService);
    archive.scan();
    const detail = archive.getDayDetail('2026-03-15');
    const keyTs = detail.captures[0].key_ts;

    const editor = activeApp.get(EditorService);
    const ast = createDefaultProjectAst(keyTs, keyTs + 2, 'rear', 'front');
    ast.segments = [
      { ...ast.segments[0], id: 'segA', startTs: keyTs, endTs: keyTs + 1, mainChannel: 'rear', pipChannel: 'front', layout: 'hero_split', muted: true },
      { ...ast.segments[0], id: 'segB', startTs: keyTs + 1, endTs: keyTs + 2, mainChannel: 'front', pipChannel: 'rear', layout: 'dual_pip', muted: false },
    ];
    ast.blurBoxes = [{ id: 'b1', channel: 'front', x: 0.2, y: 0.2, w: 0.25, h: 0.2, startTs: keyTs, endTs: keyTs + 2, strength: 12 }];

    const proj = editor.createProject({
      title: 'Two-seg export test',
      date: '2026-03-15',
      in_ts: keyTs,
      out_ts: keyTs + 2,
      project: ast,
    });

    const exportsSvc = activeApp.get(ExportsService);
    const storage = activeApp.get(StorageService);
    const db = activeApp.get(DbService);

    // Pause protection invariant
    const mp4Job = exportsSvc.createJob({ preset: 'mp4_h264', project_id: proj.id, encoder_pref: 'software' });
    db.sqlite.prepare("UPDATE export_jobs SET state = 'paused' WHERE id = ?").run(mp4Job.id);
    expect(storage.exportProtectIds().has(detail.captures[0].slots.front!.id)).toBe(true);
    db.sqlite.prepare("UPDATE export_jobs SET state = 'queued' WHERE id = ?").run(mp4Job.id);

    // Real MP4 render — output must keep 1280x720 max res across both segments
    const mp4Done = await exportsSvc.runJobById(mp4Job.id);
    expect(mp4Done.state).toBe('done');
    expect(mp4Done.output_path && fs.existsSync(mp4Done.output_path)).toBe(true);
    const mp4Info = await probeClipStreamInfo(ffprobe, mp4Done.output_path!);
    expect(mp4Info.width).toBe(1280);
    expect(mp4Info.height).toBe(720);
    expect(mp4Info.hasAudio).toBe(true);

    // Login and verify 206 inline streaming
    const login = await activeApp.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'export-pass-1' } });
    expect(login.statusCode).toBe(200);
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const streamRes = await activeApp.inject({
      method: 'GET',
      url: `/api/exports/${mp4Done.id}/file?inline=1`,
      headers: { cookie, range: 'bytes=0-127' },
    });
    expect(streamRes.statusCode).toBe(206);
    expect(streamRes.rawPayload.length).toBe(128);

    // Real 3CH PNG plate
    const pngJob = exportsSvc.createJob({ preset: 'snapshot_3ch_png', project_id: proj.id });
    const pngDone = await exportsSvc.runJobById(pngJob.id);
    expect(pngDone.state).toBe('done');
    expect(pngDone.output_bytes).toBeGreaterThan(1000);

    // Real Evidence ZIP
    const zipJob = exportsSvc.createJob({ preset: 'evidence_zip', project_id: proj.id, encoder_pref: 'software' });
    const zipDone = await exportsSvc.runJobById(zipJob.id);
    expect(zipDone.state).toBe('done');
    const zipBuf = fs.readFileSync(zipDone.output_path!);
    for (const entryName of ['video.mp4', 'route.gpx', 'telemetry.srt', 'route.geojson', 'telemetry.csv', 'SHA256SUMS.txt']) {
      expect(zipBuf.includes(Buffer.from(entryName))).toBe(true);
    }

    // Startup orphan recovery
    const orphanPart = path.join(exportsSvc.exportsDir(), '999.part.mp4');
    fs.writeFileSync(orphanPart, 'leftover');
    db.sqlite.prepare("UPDATE export_jobs SET state = 'running' WHERE id = ?").run(mp4Done.id);
    const rec = exportsSvc.recoverStartupOrphans();
    expect(rec.removedParts).toBe(1);
    expect(fs.existsSync(orphanPart)).toBe(false);
    expect(exportsSvc.getJob(mp4Done.id).state).toBe('queued');
  });
});
