import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ArchiveService } from '../src/archive/archive.service.js';
import { createApp } from '../src/main.js';
import { DeriveService, resolveMediaBinary } from '../src/media/derive.service.js';

const tmpDirs: string[] = [];
let activeApp: NestFastifyApplication | null = null;

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeTestClip(ffmpeg: string, outPath: string, freq = 440): void {
  execFileSync(
    ffmpeg,
    [
      '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=1280x720:rate=15',
      '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=2`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '64k',
      outPath,
    ],
    { stdio: 'ignore' },
  );
}

function writeGpx(filePath: string, pts: Array<{ iso: string; lat: number; lon: number; speed: number }>): void {
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.0" xmlns="http://www.topografix.com/GPX/1/0"><trk><trkseg>',
    ...pts.map(
      (p) => `<trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><time>${p.iso}</time><speed>${p.speed.toFixed(2)}</speed><course>90</course></trkpt>`,
    ),
    '</trkseg></trk></gpx>',
  ].join('\n');
  fs.writeFileSync(filePath, xml);
}

afterEach(async () => {
  if (activeApp) {
    await activeApp.close();
    activeApp = null;
  }
  delete process.env.CONFIG_DIR;
  delete process.env.RECORDINGS;
  delete process.env.VIOFOSYNC_DISABLE_WORKERS;
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Archive 2.0, DeriveService (real FFmpeg), Journeys & Global Search', () => {
  it('pairs 3CH clips, detects GPX braking anomaly, generates thumb/filmstrip/waveform/540p proxy, streams proxy 206, and searches globally', async () => {
    const ffmpeg = resolveMediaBinary('ffmpeg');
    expect(ffmpeg).toBeTruthy();

    const cfgDir = makeTmpDir('viofosync-a2-cfg-');
    const recDir = makeTmpDir('viofosync-a2-rec-');
    const dayDir = path.join(recDir, '2026-03-15');
    fs.mkdirSync(dayDir, { recursive: true });

    const hash = bcrypt.hashSync('archive-pass-1', 4);
    fs.writeFileSync(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({
        WEB_PASSWORD_HASH: hash,
        ANOMALY_BRAKE_G: -0.45,
        GEOCODE_ENABLED: false,
        LOCATIONS: [{ name: 'Home', lat: 43.65, lon: -79.38, radius_m: 120, exclude_recordings: false, is_home: true }],
      }),
    );

    const f1 = path.join(dayDir, '2026_0315_140000_0001F.MP4');
    const r1 = path.join(dayDir, '2026_0315_140001_0002R.MP4');
    const t1 = path.join(dayDir, '2026_0315_140001_0003T.MP4');
    const f2 = path.join(dayDir, '2026_0315_141500_0004F.MP4');
    makeTestClip(ffmpeg!, f1, 440);
    makeTestClip(ffmpeg!, r1, 520);
    makeTestClip(ffmpeg!, t1, 600);
    makeTestClip(ffmpeg!, f2, 480);

    // Journey 1 starts at Home with a hard brake (-0.61g), then 6-min stop, then Journey 2
    writeGpx(`${f1}.gpx`, [
      { iso: '2026-03-15T14:00:00Z', lat: 43.6500, lon: -79.3800, speed: 20.0 },
      { iso: '2026-03-15T14:00:01Z', lat: 43.6515, lon: -79.3800, speed: 14.0 },
      { iso: '2026-03-15T14:00:02Z', lat: 43.6530, lon: -79.3800, speed: 8.0 },
      { iso: '2026-03-15T14:00:10Z', lat: 43.6550, lon: -79.3800, speed: 12.0 },
      // 6-minute stop at 43.6550
      { iso: '2026-03-15T14:01:00Z', lat: 43.6550, lon: -79.3800, speed: 0.0 },
      { iso: '2026-03-15T14:07:00Z', lat: 43.6550, lon: -79.3800, speed: 0.0 },
      { iso: '2026-03-15T14:08:30Z', lat: 43.6570, lon: -79.3800, speed: 15.0 },
    ]);
    writeGpx(`${f2}.gpx`, [
      { iso: '2026-03-15T14:15:00Z', lat: 43.6570, lon: -79.3800, speed: 15.0 },
      { iso: '2026-03-15T14:15:10Z', lat: 43.6600, lon: -79.3800, speed: 25.0 },
    ]);

    process.env.CONFIG_DIR = cfgDir;
    process.env.RECORDINGS = recDir;
    process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

    activeApp = await createApp();
    await activeApp.init();
    await activeApp.getHttpAdapter().getInstance().ready();

    const archive = activeApp.get(ArchiveService);
    const derive = activeApp.get(DeriveService);
    const scanRes = archive.scan();
    expect(scanRes.indexed).toBe(4);

    // Derive artifacts on front clip 1
    const clip1 = archive.getAllDayRows('2026-03-15').find((r) => r.basename === '2026_0315_140000_0001F.MP4')!;
    const thumb = await derive.ensureThumb(clip1.id, clip1.path);
    expect(thumb && fs.existsSync(thumb)).toBe(true);
    const strip = await derive.ensureFilmstrip(clip1.id, clip1.path);
    expect(strip && fs.existsSync(strip.image)).toBe(true);
    const wave = await derive.ensureWaveform(clip1.id, clip1.path);
    expect(wave && wave.peaks.length).toBeGreaterThan(0);
    expect(wave!.peaks.some((p) => p > 0)).toBe(true);
    const proxy = await derive.ensureScrubProxy(clip1.id, clip1.path);
    expect(proxy && fs.existsSync(proxy)).toBe(true);

    // Authenticate
    const login = await activeApp.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'archive-pass-1' },
    });
    const cookie = String(login.headers['set-cookie']).split(';')[0];

    // Day detail pairs F+R+T into 3CH capture & detects Home + hard_brake anomaly
    const detailRes = await activeApp.inject({
      method: 'GET',
      url: '/api/archive/day/2026-03-15',
      headers: { cookie },
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = detailRes.json();
    expect(detail.captures[0].channels.sort()).toEqual(['front', 'rear', 'tele']);
    expect(detail.captures[0].anomalies.some((a: { kind: string }) => a.kind === 'hard_brake')).toBe(true);
    expect(detail.journeys.length).toBeGreaterThanOrEqual(2);
    expect(detail.journeys[0].start_label).toBe('Home');
    expect(detail.journeys[0].start_place_kind).toBe('home');
    expect(detail.journeys[0].capture_keys.length).toBeGreaterThan(0);
    expect(detail.journeys[1].capture_keys.length).toBeGreaterThan(0);
    expect(detail.journeys[0].capture_keys[0]).toBe(detail.captures[0].key_ts);
    expect(detail.journeys[1].capture_keys[0]).toBe(detail.captures[1].key_ts);
    expect(detail.journeys[0].capture_keys[0]).not.toBe(detail.journeys[1].capture_keys[0]);

    // GET /api/archive/journeys returns newest-first summary items without heavy points[]
    const jListRes = await activeApp.inject({
      method: 'GET',
      url: '/api/archive/journeys',
      headers: { cookie },
    });
    expect(jListRes.statusCode).toBe(200);
    const jList = jListRes.json();
    expect(jList.journeys.length).toBeGreaterThanOrEqual(2);
    expect(jList.journeys[0].start_ts).toBeGreaterThanOrEqual(jList.journeys[1].start_ts);
    expect(jList.journeys[0].clip_count).toBeGreaterThanOrEqual(1);
    expect(jList.journeys[0].preview_clip_id).toBeTruthy();
    expect('points' in jList.journeys[0]).toBe(false);

    // Non-blocking waveform request on uncached clip (f2) returns immediately with empty peaks
    const clip2 = archive.getAllDayRows('2026-03-15').find((r) => r.basename === '2026_0315_141500_0004F.MP4')!;
    const nbWaveRes = await activeApp.inject({
      method: 'GET',
      url: `/api/archive/clip/${clip2.id}/waveform?non_blocking=1`,
      headers: { cookie },
    });
    expect(nbWaveRes.statusCode).toBe(200);
    expect(nbWaveRes.json().peaks).toEqual([]);

    // Proxy 206 streaming header
    const proxyRes = await activeApp.inject({
      method: 'GET',
      url: `/api/archive/clip/${clip1.id}/video?inline=1&proxy=1`,
      headers: { cookie, range: 'bytes=0-127' },
    });
    expect(proxyRes.statusCode).toBe(206);
    expect(proxyRes.headers['x-viofo-video-tier']).toBe('proxy');
    expect(proxyRes.rawPayload.length).toBe(128);

    // Global Search: by place, anomaly, and min speed
    const byPlace = await activeApp.inject({
      method: 'GET',
      url: '/api/archive/search?q=Home',
      headers: { cookie },
    });
    expect(byPlace.json().total_journeys).toBeGreaterThanOrEqual(1);

    const byAnomaly = await activeApp.inject({
      method: 'GET',
      url: '/api/archive/search?anomaly=hard_brake',
      headers: { cookie },
    });
    expect(byAnomaly.json().total_captures).toBeGreaterThanOrEqual(1);

    const bySpeed = await activeApp.inject({
      method: 'GET',
      url: '/api/archive/search?min_speed_kmh=80',
      headers: { cookie },
    });
    expect(bySpeed.json().total_journeys).toBeGreaterThanOrEqual(1);

    // Flat-grouped clip (group_name = null) stays visible under from/to date filters
    const flatDay = archive.listDaysDetailed({ from: '2026-03-15', to: '2026-03-15' });
    expect(flatDay.days.some((d) => d.day === '2026-03-15')).toBe(true);
    const allRows = archive.getAllDayRows('2026-03-15');
    expect(allRows.length).toBeGreaterThanOrEqual(1);
    const db = activeApp.get(ArchiveService)['db'].sqlite;
    db.prepare('UPDATE clip_index SET group_name = NULL WHERE id = ?').run(clip1.id);
    const withNullGroup = archive.listDaysDetailed({ from: '2026-03-15', to: '2026-03-15' });
    expect(withNullGroup.days[0].clip_count).toBe(4);
    expect(archive.deleteClips([clip1.id], true).deleted).toBe(1);
    expect(fs.existsSync(derive.thumbPath(clip1.id))).toBe(false);
    expect(fs.existsSync(derive.proxyPath(clip1.id))).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM derive_queue WHERE clip_id = ?').get(clip1.id)).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM clip_waveforms WHERE clip_id = ?').get(clip1.id)).toEqual({ n: 0 });

    // Non-daily grouping (monthly + RO) must resolve day detail, listDays, and route filters via day_key
    const monthlyDir = path.join(recDir, '2026-04');
    const roDir = path.join(recDir, 'RO');
    fs.mkdirSync(monthlyDir, { recursive: true });
    fs.mkdirSync(roDir, { recursive: true });
    makeTestClip(ffmpeg!, path.join(monthlyDir, '2026_0412_090000_0001F.MP4'), 440);
    makeTestClip(ffmpeg!, path.join(roDir, '2026_0412_090100_0002F.MP4'), 520);
    archive.scan();
    const aprDays = archive.listDaysDetailed({ from: '2026-04-12', to: '2026-04-12' });
    expect(aprDays.days).toHaveLength(1);
    expect(aprDays.days[0].clip_count).toBe(2);
    const aprDetail = archive.getDayDetail('2026-04-12');
    expect(aprDetail.captures).toHaveLength(2);
    const aprRouteRes = await activeApp.inject({
      method: 'GET',
      url: '/api/archive/day/2026-04-12/route?ro=false',
      headers: { cookie },
    });
    expect(aprRouteRes.statusCode).toBe(200);

    // DeriveService.reconcileOrphans resets stuck 'running' rows back to 'pending'
    const aprClip = archive.getAllDayRows('2026-04-12')[0];
    derive.enqueue(aprClip.id, 1);
    db.prepare("UPDATE derive_queue SET state = 'running' WHERE clip_id = ?").run(aprClip.id);
    expect(derive.reconcileOrphans()).toBe(1);
    expect(db.prepare('SELECT state FROM derive_queue WHERE clip_id = ?').get(aprClip.id)).toEqual({ state: 'pending' });

    // Materialized journey_summaries reflects the remaining journey (1 after clip1 deletion) & SQL pagination works
    const sumCount = (db.prepare('SELECT COUNT(*) AS n FROM journey_summaries').get() as { n: number }).n;
    expect(sumCount).toBe(1);
    const page1 = archive.listDaysDetailed({ page: 1, perPage: 1, sort: 'desc' });
    expect(page1.total).toBe(2);
    expect(page1.days).toHaveLength(1);
    expect(page1.days[0].day).toBe('2026-04-12');

    // indexSingleFile indexes a single clip cleanly without full tree rescan
    const singlePath = path.join(monthlyDir, '2026_0415_100000_0005F.MP4');
    makeTestClip(ffmpeg!, singlePath, 440);
    const singleIdx = archive.indexSingleFile(singlePath);
    expect(singleIdx).toBeTruthy();
    expect(singleIdx!.dayKey).toBe('2026-04-15');
    expect(archive.getAllDayRows('2026-04-15')).toHaveLength(1);
  });
});
