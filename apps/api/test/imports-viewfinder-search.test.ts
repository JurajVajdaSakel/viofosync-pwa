import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveSearchService } from '../src/archive/archive-search.service.js';
import { ArchiveService } from '../src/archive/archive.service.js';
import { AuthService } from '../src/auth/auth.service.js';
import { CamerasService } from '../src/cameras/cameras.service.js';
import { CameraConnectionCoordinator } from '../src/cameras/coordinator.service.js';
import { SettingsService } from '../src/config/settings.service.js';
import { DbService } from '../src/db/db.service.js';
import { GeocodeService } from '../src/gps/geocode.service.js';
import { HubService } from '../src/hub/hub.service.js';
import { ImportsController } from '../src/imports/imports.controller.js';
import { LogsService } from '../src/logs/logs.service.js';
import { DeriveService } from '../src/media/derive.service.js';
import { parseLiveViewRtspPath } from '../src/novatek/novatek-parsers.js';
import { NovatekService } from '../src/novatek/novatek.service.js';
import { ViewfinderService } from '../src/novatek/viewfinder.service.js';
import { QueueService } from '../src/queue/queue.service.js';
import { StorageService } from '../src/storage/storage.service.js';

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeStack(cfgExtra: Record<string, unknown> = {}) {
  const cfgDir = makeTmpDir('viofo-p6-cfg-');
  const recDir = makeTmpDir('viofo-p6-rec-');
  fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ ADDRESS: '192.168.1.254', ...cfgExtra }));
  process.env.CONFIG_DIR = cfgDir;
  process.env.RECORDINGS = recDir;
  process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

  const settings = new SettingsService();
  const db = new DbService();
  const auth = new AuthService(settings);
  const hub = new HubService(auth);
  const logs = new LogsService(db, hub);
  const cameras = new CamerasService(db, settings);
  cameras.onModuleInit();
  const derive = new DeriveService(settings, db);
  const geocode = new GeocodeService(db, settings, logs);
  const archive = new ArchiveService(db, settings, hub, derive, geocode, cameras);
  const storage = new StorageService(settings, db);
  const queue = new QueueService(db, settings, hub);
  const imports = new ImportsController(settings, queue, storage, archive);
  const coord = new CameraConnectionCoordinator();
  const novatek = new NovatekService(coord);
  const viewfinder = new ViewfinderService(settings, coord, hub, novatek);
  const search = new ArchiveSearchService(archive, settings, geocode, db);
  return { cfgDir, recDir, settings, db, archive, storage, queue, imports, viewfinder, search };
}

afterEach(() => {
  delete process.env.CONFIG_DIR;
  delete process.env.RECORDINGS;
  delete process.env.VIOFOSYNC_DISABLE_WORKERS;
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('Phase 6: ImportsController, ViewfinderService & ArchiveSearchService coverage', () => {
  it('scans allowed dir, rejects traversal, checks presence, and uploads MP4 directly into clip_index', async () => {
    const s = makeStack();
    const importDir = path.join(s.recDir, 'import');
    fs.mkdirSync(importDir, { recursive: true });
    fs.writeFileSync(path.join(importDir, '2026_0315_120000_0001F.MP4'), Buffer.alloc(128, 0x11));
    fs.writeFileSync(path.join(importDir, 'ignore-me.txt'), 'nope');

    const scanRes = await s.imports.scan({ path: importDir });
    expect(scanRes.recognised).toHaveLength(1);
    expect(scanRes.skipped_count).toBe(1);
    expect(scanRes.present_count).toBe(0);

    await expect(s.imports.scan({ path: '/etc' })).rejects.toThrow(/outside allowed directories/);

    const payload = Buffer.alloc(256, 0x42);
    const req = {
      raw: Readable.from([payload]),
      headers: { 'x-import-path': '2026_0315_120500_0002F.MP4', 'x-import-size': '256' },
    } as never;
    const upRes = await s.imports.upload(req);
    expect(upRes).toEqual({ status: 'imported', filename: '2026_0315_120500_0002F.MP4', size_bytes: 256 });

    const indexed = s.db.sqlite
      .prepare("SELECT basename, size_bytes FROM clip_index WHERE basename = '2026_0315_120500_0002F.MP4'")
      .get();
    expect(indexed).toEqual({ basename: '2026_0315_120500_0002F.MP4', size_bytes: 256 });

    const presence = s.imports.present({
      files: [{ name: '2026_0315_120500_0002F.MP4', size: 256 }, { name: 'missing.MP4', size: 100 }],
    });
    expect(presence.present).toEqual(['2026_0315_120500_0002F.MP4']);
    expect(presence.skipped).toEqual([]);

    s.db.onModuleDestroy();
  });

  it('validates RTSP paths, formats IPv4/IPv6/port-stripped URLs, and returns status', async () => {
    const s = makeStack();
    expect(s.viewfinder.validateRtspPath('xxxx.mov')).toBe('xxxx.mov');
    expect(() => s.viewfinder.validateRtspPath('../etc/passwd')).toThrow();
    expect(() => s.viewfinder.validateRtspPath('-i bad')).toThrow();

    const buildUrl = (s.viewfinder as unknown as { buildRtspUrlFor: (h: string, p: string) => string }).buildRtspUrlFor.bind(s.viewfinder);
    expect(buildUrl('192.168.1.254:8080', 'xxxx.mov')).toBe('rtsp://192.168.1.254/xxxx.mov');
    expect(buildUrl('::1', 'xxxx.mov')).toBe('rtsp://[::1]/xxxx.mov');
    expect(buildUrl('[fe80::1]:80', 'live/0')).toBe('rtsp://[fe80::1]/live/0');

    const st = await s.viewfinder.getStatus('xxxx.mov');
    expect(st.rtsp_path).toBe('xxxx.mov');
    expect(st.host).toBe('192.168.1.254');

    s.db.onModuleDestroy();
  });

  it('discovers RTSP path via cmd=2019, toggles cmd=2015, snaps cmd=2017, and switches cmd=8202', async () => {
    const http = await import('node:http');
    const seen: string[] = [];
    let activeSrc = 0;
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const cmd = u.searchParams.get('cmd') ?? '';
      seen.push(`${cmd}:${u.searchParams.get('par') ?? ''}`);
      res.writeHead(200, { 'content-type': 'text/xml' });
      if (cmd === '2019') {
        res.end('<Function><Status>0</Status><MovieLiveViewLink>rtsp://127.0.0.1/live/front.mov</MovieLiveViewLink></Function>');
      } else if (cmd === '3012') {
        res.end('<Function><String>A329S_V1.0_20260101</String></Function>');
      } else if (cmd === '3014') {
        res.end(`<Function><Cmd>2001</Cmd><Status>0</Status><Cmd>8202</Cmd><Status>${activeSrc}</Status></Function>`);
      } else if (cmd === '8202') {
        activeSrc = Number(u.searchParams.get('par') ?? 0);
        res.end('<Function><Status>0</Status></Function>');
      } else {
        res.end('<Function><Status>0</Status></Function>');
      }
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const port = (srv.address() as { port: number }).port;
      const s = makeStack({ ADDRESS: `127.0.0.1:${port}` });

      expect(parseLiveViewRtspPath({ Status: '0', MovieLiveViewLink: 'rtsp://192.168.1.254/live/0.mov' })).toBe('live/0.mov');
      expect(parseLiveViewRtspPath({ Status: '0', String: 'xxxx.mov' })).toBe('xxxx.mov');
      expect(parseLiveViewRtspPath({ Status: '0', String: '../secret' })).toBeNull();
      expect(parseLiveViewRtspPath({ Status: '-1', MovieLiveViewLink: 'rtsp://192.168.1.254/xxxx.mov' })).toBeNull();

      const st = await s.viewfinder.getStatus();
      expect(st.rtsp_path).toBe('live/front.mov');
      expect(st.discovered).toBe(true);
      expect(st.video_source_cmd).toBe(8202);
      expect(st.video_source_current).toBe(0);
      expect(st.video_source_options.length).toBeGreaterThan(0);

      const snap = await s.viewfinder.takeSnapshot();
      expect(snap.ok).toBe(true);
      expect(seen).toContain('2017:');

      const sw = await s.viewfinder.switchVideoSource(1);
      expect(sw.ok).toBe(true);
      expect(sw.applied_index).toBe(1);
      expect(seen).toContain('8202:1');

      const started = await (s.viewfinder as unknown as { novatek: NovatekService }).novatek.setLiveViewActive(`127.0.0.1:${port}`, true);
      const stopped = await (s.viewfinder as unknown as { novatek: NovatekService }).novatek.setLiveViewActive(`127.0.0.1:${port}`, false);
      expect(started).toBe(true);
      expect(stopped).toBe(true);
      expect(seen).toContain('2015:1');
      expect(seen).toContain('2015:0');

      s.db.onModuleDestroy();
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('searches archive by filename, location label, date range, kind, anomaly, and minSpeedKmh', () => {
    const s = makeStack({
      LOCATIONS: [{ name: 'Downtown Office', lat: 43.655, lon: -79.38, radius_m: 150, exclude_recordings: false, is_home: false }],
    });
    const day1 = path.join(s.recDir, '2026-03-10');
    const day2 = path.join(s.recDir, '2026-03-12');
    fs.mkdirSync(day1, { recursive: true });
    fs.mkdirSync(day2, { recursive: true });
    const gpxFast = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="43.6500" lon="-79.3800"><time>2026-03-10T10:00:00Z</time><speed>25</speed></trkpt>
      <trkpt lat="43.6550" lon="-79.3800"><time>2026-03-10T10:01:00Z</time><speed>28</speed></trkpt>
      <trkpt lat="43.6600" lon="-79.3800"><time>2026-03-10T10:02:00Z</time><speed>30</speed></trkpt>
    </trkseg></trk></gpx>`;
    const nowSec = Math.floor(Date.now() / 1000);
    const f1 = path.join(day1, '2026_0310_100000_0001F.MP4');
    const f2 = path.join(day2, '2026_0312_150000_0002F.MP4');
    fs.writeFileSync(f1, Buffer.alloc(64));
    fs.writeFileSync(`${f1}.gpx`, gpxFast);
    fs.writeFileSync(f2, Buffer.alloc(64));

    s.db.sqlite
      .prepare(
        `INSERT INTO clip_index (path, basename, day_key, timestamp, camera, sequence, event_type, event_kind, size_bytes, has_gpx, scanned_at)
         VALUES (?, '2026_0310_100000_0001F.MP4', '2026-03-10', 1773136800, 'F', 1, 'normal', 'normal', 64, 1, ?)`,
      )
      .run(f1, nowSec);
    const clip2Id = Number(
      s.db.sqlite
        .prepare(
          `INSERT INTO clip_index (path, basename, day_key, timestamp, camera, sequence, event_type, event_kind, size_bytes, has_gpx, scanned_at)
           VALUES (?, '2026_0312_150000_0002F.MP4', '2026-03-12', 1773327600, 'F', 2, 'ro', 'ro', 64, 0, ?)`,
        )
        .run(f2, nowSec).lastInsertRowid,
    );
    s.db.sqlite
      .prepare("INSERT INTO clip_anomalies (clip_id, ts, kind, peak_g, speed_mps, lat, lon) VALUES (?, 1773327610, 'hard_brake', -0.62, 12, 43.65, -79.38)")
      .run(clip2Id);
    s.archive.refreshDayJourneySummaries('2026-03-10');
    s.archive.refreshDayJourneySummaries('2026-03-12');

    expect(s.search.search({ q: 'Downtown' }).total_journeys).toBe(1);
    expect(s.search.search({ q: '0002F' }).total_captures).toBe(1);
    expect(s.search.search({ from: '2026-03-12', to: '2026-03-12' }).total_captures).toBe(1);
    expect(s.search.search({ kind: 'ro' }).total_captures).toBe(1);
    expect(s.search.search({ anomaly: 'hard_brake' }).total_captures).toBe(1);
    expect(s.search.search({ minSpeedKmh: 90 }).total_journeys).toBe(1);
    expect(s.search.search({ minSpeedKmh: 180 }).total_journeys).toBe(0);

    s.db.onModuleDestroy();
  });
});
