import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { DashboardDto } from '@viofosync/shared';
import { DbService } from '../src/db/db.service.js';
import { createApp } from '../src/main.js';

const tmpDirs: string[] = [];
let activeApp: NestFastifyApplication | null = null;

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function extractCookie(setCookie: string | string[] | undefined): string {
  if (!setCookie) return '';
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first.split(';')[0];
}

function buildSampleGpx(startIso: string, points: Array<{ lat: number; lon: number; speed: number; offsetS: number }>): string {
  const startMs = Date.parse(startIso);
  const trkpts = points
    .map((p) => {
      const t = new Date(startMs + p.offsetS * 1000).toISOString();
      return `<trkpt lat="${p.lat}" lon="${p.lon}"><time>${t}</time><speed>${p.speed}</speed></trkpt>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1"><trk><trkseg>${trkpts}</trkseg></trk></gpx>`;
}

afterEach(async () => {
  if (activeApp) {
    await activeApp.close();
    activeApp = null;
  }
  delete process.env.CONFIG_DIR;
  delete process.env.RECORDINGS;
  delete process.env.VIOFOSYNC_DISABLE_WORKERS;
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('Dashboard API aggregator', () => {
  it('returns 401 when unauthenticated, aggregates SQLite data without camera I/O, deduplicates incidents, and scopes by camera_id', async () => {
    const cfgDir = makeTmpDir('viofo-dash-cfg-');
    const recDir = makeTmpDir('viofo-dash-rec-');
    process.env.CONFIG_DIR = cfgDir;
    process.env.RECORDINGS = recDir;
    process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

    activeApp = await createApp();
    await activeApp.init();
    await activeApp.getHttpAdapter().getInstance().ready();

    // Unauthenticated guard
    const unauth = await activeApp.inject({ method: 'GET', url: '/api/dashboard' });
    expect(unauth.statusCode).toBe(401);

    const setupRes = await activeApp.inject({
      method: 'POST',
      url: '/setup',
      payload: {
        address: '192.168.10.20',
        password: 'dashboard-password-123',
        confirm: 'dashboard-password-123',
        scope: 'everything',
      },
    });
    expect(setupRes.statusCode).toBe(201);
    const cookie = extractCookie(setupRes.headers['set-cookie']);
    const csrf = setupRes.json().csrf as string;

    // Invalid camera_id returns 400
    const badCam = await activeApp.inject({ method: 'GET', url: '/api/dashboard?camera_id=abc', headers: { cookie } });
    expect(badCam.statusCode).toBe(400);

    // Create second vehicle
    const cam2Res = await activeApp.inject({
      method: 'POST',
      url: '/api/cameras',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { name: 'Second Car', color: '#22c55e', address_primary: '192.168.20.99' },
    });
    expect(cam2Res.statusCode).toBe(201);
    const cam2Id = cam2Res.json().id as number;

    const db = activeApp.get(DbService);
    const defaultCam = db.sqlite.prepare('SELECT id FROM cameras WHERE is_default = 1').get() as { id: number };
    const cam1Id = defaultCam.id;

    // Seed recordings & GPX sidecar for cam1
    const day = '2026-12-29';
    const dayDir = path.join(recDir, day);
    const roDir = path.join(dayDir, 'RO');
    fs.mkdirSync(roDir, { recursive: true });

    const frontFile = path.join(dayDir, '2026_1229_100000_000001F.MP4');
    const rearFile = path.join(dayDir, '2026_1229_100000_000001R.MP4');
    const roFrontFile = path.join(roDir, '2026_1229_100200_000002F.MP4');
    const roRearFile = path.join(roDir, '2026_1229_100200_000002R.MP4');
    const cam2File = path.join(dayDir, '2026_1229_110000_000003F.MP4');
    for (const f of [frontFile, rearFile, roFrontFile, roRearFile, cam2File]) {
      fs.writeFileSync(f, Buffer.alloc(1024));
    }

    const baseTs = Math.floor(Date.parse('2026-12-29T10:00:00Z') / 1000);
    const gpxPath = `${frontFile}.gpx`;
    fs.writeFileSync(
      gpxPath,
      buildSampleGpx('2026-12-29T10:00:00Z', [
        { lat: 43.651, lon: -79.381, speed: 12, offsetS: 0 },
        { lat: 43.655, lon: -79.384, speed: 16, offsetS: 20 },
        { lat: 43.661, lon: -79.388, speed: 18, offsetS: 45 },
        { lat: 43.668, lon: -79.392, speed: 14, offsetS: 70 },
      ]),
    );

    const insClip = db.sqlite.prepare(
      `INSERT INTO clip_index
        (path, basename, group_name, day_key, timestamp, camera, sequence, event_type, event_kind, size_bytes, has_gpx, gps_examined, locked, duration_s, scanned_at, camera_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 60, ?, ?)`,
    );
    const c1FrontId = Number(insClip.run(frontFile, path.basename(frontFile), day, day, baseTs, 'F', 1, 'normal', 'normal', 1024, 1, 0, baseTs, cam1Id).lastInsertRowid);
    insClip.run(rearFile, path.basename(rearFile), day, day, baseTs, 'R', 1, 'normal', 'normal', 1024, 0, 0, baseTs, cam1Id);
    const c2RoFrontId = Number(insClip.run(roFrontFile, path.basename(roFrontFile), day, day, baseTs + 120, 'F', 2, 'ro', 'ro', 1024, 0, 1, baseTs, cam1Id).lastInsertRowid);
    const c2RoRearId = Number(insClip.run(roRearFile, path.basename(roRearFile), day, day, baseTs + 120, 'R', 2, 'ro', 'ro', 1024, 0, 1, baseTs, cam1Id).lastInsertRowid);
    insClip.run(cam2File, path.basename(cam2File), day, day, baseTs + 3600, 'F', 3, 'ro', 'ro', 2048, 0, 1, baseTs, cam2Id);

    // Seed anomaly on BOTH front & rear of RO bucket to verify dedup prefers front
    const insAnom = db.sqlite.prepare(
      'INSERT INTO clip_anomalies (clip_id, ts, kind, peak_g, speed_mps, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    insAnom.run(c2RoRearId, baseTs + 122, 'hard_brake', -0.58, 14, 43.655, -79.384);
    insAnom.run(c2RoFrontId, baseTs + 122, 'hard_brake', -0.62, 15, 43.655, -79.384);
    insAnom.run(c1FrontId, baseTs + 20, 'sharp_turn', 0.48, 12, 43.651, -79.381);

    // Seed local geocode cache entry (no network lookup)
    db.sqlite
      .prepare('INSERT INTO geocode_cache (lat_key, lon_key, label, fetched_at) VALUES (?, ?, ?, ?)')
      .run(43.655, -79.384, 'King St W', baseTs);

    // Seed download_queue
    const nowSec = Math.floor(Date.now() / 1000);
    const insQueue = db.sqlite.prepare(
      `INSERT INTO download_queue (filename, source_dir, remote_size, state, priority, attempts, enqueued_at, finished_at, camera_id)
       VALUES (?, '/DCIM/Movie', ?, ?, 0, 0, ?, ?, ?)`,
    );
    insQueue.run('Q_PENDING_1.MP4', 5000, 'pending', nowSec, null, cam1Id);
    insQueue.run('Q_PENDING_2.MP4', 3000, 'downloading', nowSec, null, cam2Id);
    insQueue.run('Q_FAILED.MP4', 4000, 'failed', nowSec, null, cam1Id);
    insQueue.run('Q_SKIPPED.MP4', 2000, 'skipped', nowSec, null, cam1Id);
    insQueue.run('Q_DONE_TODAY.MP4', 6000, 'done', nowSec, nowSec - 10, cam1Id);
    insQueue.run('Q_DONE_OLD.MP4', 6000, 'done', nowSec - 172800, nowSec - 172800, cam1Id);

    // Seed export_jobs
    db.sqlite
      .prepare(
        `INSERT INTO export_jobs (type, preset, title, clip_ids, state, progress, created_at)
         VALUES ('join', 'mp4_h264', 'Morning Commute', ?, 'done', 1.0, ?)`,
      )
      .run(JSON.stringify([c1FrontId]), nowSec - 60);

    // Seed app_log (1 WARN + 1 ERROR in 24h, 1 old ERROR outside 24h)
    const insLog = db.sqlite.prepare(
      'INSERT INTO app_log (ts, levelno, level, logger, message, exc_text) VALUES (?, ?, ?, ?, ?, NULL)',
    );
    insLog.run(nowSec - 120, 30, 'WARNING', 'sync', 'Dashcam slow response');
    insLog.run(nowSec - 30, 40, 'ERROR', 'sync', 'Socket timeout');
    insLog.run(nowSec - 172800, 40, 'ERROR', 'sync', 'Old error');

    // Global dashboard
    const res = await activeApp.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as DashboardDto;

    expect(body.camera_id).toBeNull();
    expect(body.distance_units).toBe('km');
    expect(body.archive.clip_count).toBe(5);
    expect(body.archive.day_count).toBe(1);
    expect(body.archive.anomaly_count).toBe(3);
    expect(body.archive.latest_day).toBe(day);

    expect(body.queue.pending_count).toBe(2);
    expect(body.queue.pending_bytes).toBe(8000);
    expect(body.queue.failed_count).toBe(1);
    expect(body.queue.skipped_count).toBe(1);
    expect(body.queue.done_today_count).toBe(1);

    expect(body.recent_journeys.length).toBeGreaterThanOrEqual(1);
    expect(body.latest_journey_map).not.toBeNull();
    expect(body.latest_journey_map?.day).toBe(day);
    expect(body.latest_journey_map?.journey.points.length).toBeGreaterThanOrEqual(2);

    // Deduplicated incidents: cam2 RO + cam1 RO (front preferred over rear) + cam1 sharp_turn
    expect(body.recent_incidents.length).toBe(3);
    const cam1Ro = body.recent_incidents.find((i) => i.clip_id === c2RoFrontId);
    expect(cam1Ro).toBeDefined();
    expect(cam1Ro?.kind).toBe('hard_brake');
    expect(cam1Ro?.peak_g).toBeCloseTo(-0.62, 2);
    expect(cam1Ro?.place_label).toBe('King St W');
    expect(body.recent_incidents.some((i) => i.clip_id === c2RoRearId)).toBe(false);

    expect(body.recent_exports).toHaveLength(1);
    expect(body.recent_exports[0].title).toBe('Morning Commute');
    expect(body.mqtt_enabled).toBe(false);
    expect(body.logs.warn_count_24h).toBe(1);
    expect(body.logs.error_count_24h).toBe(1);
    expect(body.logs.latest_error?.message).toBe('Socket timeout');

    // Scoped by camera_id
    const scopedRes = await activeApp.inject({
      method: 'GET',
      url: `/api/dashboard?camera_id=${cam2Id}`,
      headers: { cookie },
    });
    expect(scopedRes.statusCode).toBe(200);
    const scoped = scopedRes.json() as DashboardDto;
    expect(scoped.camera_id).toBe(cam2Id);
    expect(scoped.archive.clip_count).toBe(1);
    expect(scoped.queue.pending_count).toBe(1);
    expect(scoped.queue.pending_bytes).toBe(3000);
    expect(scoped.queue.failed_count).toBe(0);
    expect(scoped.recent_incidents).toHaveLength(1);
    expect(scoped.recent_incidents[0].kind).toBe('ro');
    expect(scoped.recent_journeys).toHaveLength(0);
  });
});
