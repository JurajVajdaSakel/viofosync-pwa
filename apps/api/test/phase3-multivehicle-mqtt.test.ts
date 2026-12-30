import 'reflect-metadata';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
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
import { LogsService } from '../src/logs/logs.service.js';
import { DeriveService } from '../src/media/derive.service.js';
import { MqttService } from '../src/mqtt/mqtt.service.js';
import { NovatekService } from '../src/novatek/novatek.service.js';
import { QueueService } from '../src/queue/queue.service.js';
import { SyncWorkerService } from '../src/queue/sync-worker.service.js';
import { StorageService } from '../src/storage/storage.service.js';

const tmpDirs: string[] = [];
const servers: http.Server[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

async function startMockCamera(files: Record<string, Buffer>): Promise<{ port: number; server: http.Server }> {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.searchParams.get('cmd') === '3014') {
      res.writeHead(200, { 'content-type': 'text/xml' });
      res.end('<Function><Cmd>2001</Cmd><Status>0</Status></Function>');
      return;
    }
    if (u.pathname === '/DCIM/Movie' || u.pathname === '/DCIM/Movie/RO') {
      const list = Object.keys(files).filter((fp) => {
        const isRo = fp.includes('/RO/');
        return u.pathname.endsWith('/RO') ? isRo : !isRo;
      });
      if (list.length === 0) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(list.map((fp) => `<a href="${fp}"><b>${path.basename(fp)}</b></a><td align=right>1.00 MB`).join('\n'));
      return;
    }
    if (u.pathname === '/DCIM/Movie/Parking') {
      res.writeHead(404);
      res.end();
      return;
    }
    const data = files[u.pathname];
    if (!data) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(req.method === 'HEAD' ? 200 : 200, { 'content-length': String(data.length) });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { port: (server.address() as AddressInfo).port, server };
}

function makeStack(cfgExtra: Record<string, unknown> = {}) {
  const cfgDir = makeTmpDir('viofo-p3-cfg-');
  const recDir = makeTmpDir('viofo-p3-rec-');
  fs.writeFileSync(
    path.join(cfgDir, 'config.json'),
    JSON.stringify({
      ENABLE_SCHEDULED_SYNC: false,
      GPS_EXTRACT: false,
      ...cfgExtra,
    }),
  );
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
  const coord = new CameraConnectionCoordinator();
  const novatek = new NovatekService(coord);
  const storage = new StorageService(settings, db);
  const derive = new DeriveService(settings, db);
  const geocode = new GeocodeService(db, settings, logs);
  const archive = new ArchiveService(db, settings, hub, derive, geocode, cameras);
  const queue = new QueueService(db, settings, hub);
  const notifyStub = { notifyEvent: async () => ({ webhook_sent: false, push_sent: 0 }) } as never;
  const worker = new SyncWorkerService(settings, db, queue, archive, storage, novatek, coord, hub, logs, notifyStub, cameras);
  const mqtt = new MqttService(settings, hub, storage);
  const search = new ArchiveSearchService(archive, settings, geocode, db);
  return { cfgDir, recDir, settings, db, hub, cameras, archive, storage, queue, worker, mqtt, search };
}

afterEach(async () => {
  delete process.env.CONFIG_DIR;
  delete process.env.RECORDINGS;
  delete process.env.VIOFOSYNC_DISABLE_WORKERS;
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase 3: multi-vehicle round-robin sync, per-vehicle retention, MQTT & Phase 2 polish', () => {
  it('syncs two vehicles round-robin with independent scopes, tags camera_id, and survives one offline vehicle', async () => {
    const cam1 = await startMockCamera({
      '/DCIM/Movie/2026_0315_100000_0001F.MP4': Buffer.alloc(180, 0x11),
    });
    const cam2 = await startMockCamera({
      '/DCIM/Movie/2026_0315_100100_0002F.MP4': Buffer.alloc(180, 0x22),
      '/DCIM/Movie/RO/2026_0315_100200_0003F.MP4': Buffer.alloc(180, 0x33),
    });

    const s = makeStack({ ADDRESS: `127.0.0.1:${cam1.port}` });
    const car1Id = s.cameras.getDefaultId()!;
    const car2 = s.cameras.create({
      name: 'Track Car',
      color: '#ef4444',
      address_primary: `127.0.0.1:${cam2.port}`,
      primary_scope: 'ro_only',
    });

    await s.worker.runCycle();

    const rows = s.db.sqlite
      .prepare('SELECT basename, camera_id FROM clip_index ORDER BY basename')
      .all() as Array<{ basename: string; camera_id: number }>;
    expect(rows).toEqual([
      { basename: '2026_0315_100000_0001F.MP4', camera_id: car1Id },
      { basename: '2026_0315_100200_0003F.MP4', camera_id: car2.id },
    ]);

    const held = s.db.sqlite
      .prepare("SELECT state, camera_id FROM download_queue WHERE filename = '2026_0315_100100_0002F.MP4'")
      .get() as { state: string; camera_id: number };
    expect(held).toEqual({ state: 'pending', camera_id: car2.id });

    // Take car1 offline and verify car2 still syncs cleanly
    await new Promise<void>((resolve) => cam1.server.close(() => resolve()));
    servers.splice(servers.indexOf(cam1.server), 1);
    s.cameras.update(car2.id, { primary_scope: 'everything' });

    await s.worker.runCycle();

    const car2Clip = s.db.sqlite
      .prepare("SELECT camera_id FROM clip_index WHERE basename = '2026_0315_100100_0002F.MP4'")
      .get() as { camera_id: number } | undefined;
    expect(car2Clip).toEqual({ camera_id: car2.id });
    expect(s.hub.lastState.dashcam_online).toBe(true);

    s.db.onModuleDestroy();
  });

  it('enforces per-vehicle retention_max_days and cleans stale journey_summaries', () => {
    const s = makeStack({ RETENTION_MAX_DAYS: 0, RETENTION_DISK_PCT: 0 });
    const car1Id = s.cameras.getDefaultId()!;
    s.cameras.update(car1Id, { retention_max_days: 7 });
    const car2 = s.cameras.create({ name: 'Second', color: '#22c55e', retention_max_days: 30 });

    const nowSec = Math.floor(Date.now() / 1000);
    const oldTs = nowSec - 12 * 86400;
    const dayDir = path.join(s.recDir, '2026-03-01');
    fs.mkdirSync(dayDir, { recursive: true });
    const f1 = path.join(dayDir, '2026_0301_100000_0001F.MP4');
    const f2 = path.join(dayDir, '2026_0301_100100_0002F.MP4');
    fs.writeFileSync(f1, Buffer.alloc(128, 0xaa));
    fs.writeFileSync(f2, Buffer.alloc(128, 0xbb));

    s.db.sqlite
      .prepare(
        `INSERT INTO clip_index (path, basename, day_key, timestamp, camera, sequence, event_type, size_bytes, scanned_at, camera_id)
         VALUES (?, '2026_0301_100000_0001F.MP4', '2026-03-01', ?, 'F', 1, 'normal', 128, ?, ?)`,
      )
      .run(f1, oldTs, nowSec, car1Id);
    s.db.sqlite
      .prepare(
        `INSERT INTO clip_index (path, basename, day_key, timestamp, camera, sequence, event_type, size_bytes, scanned_at, camera_id)
         VALUES (?, '2026_0301_100100_0002F.MP4', '2026-03-01', ?, 'F', 2, 'normal', 128, ?, ?)`,
      )
      .run(f2, oldTs, nowSec, car2.id);
    s.db.sqlite
      .prepare(
        `INSERT INTO journey_summaries (
          day_key, camera_id, journey_idx, start_ts, end_ts, start_lat, start_lon, end_lat, end_lon,
          distance_m, duration_s, max_speed_mps, avg_speed_mps, capture_keys_json
        ) VALUES ('2026-03-01', ?, 0, ?, ?, 43.0, -79.0, 43.1, -79.1, 1000, 60, 20, 15, '[]')`,
      )
      .run(car1Id, oldTs, oldTs + 60);

    const evicted = s.storage.sweepRetention();
    expect(evicted).toBe(1);
    expect(fs.existsSync(f1)).toBe(false);
    expect(fs.existsSync(f2)).toBe(true);
    expect(s.db.sqlite.prepare("SELECT COUNT(*) AS n FROM journey_summaries WHERE day_key = '2026-03-01'").get()).toEqual({ n: 0 });

    s.db.onModuleDestroy();
  });

  it('builds MQTT discovery with LWT availability and Sync Now button, and triggers sync on command message', () => {
    const s = makeStack({ MQTT_NODE_ID: 'garage', MQTT_DISCOVERY_PREFIX: 'homeassistant' });
    const payloads = s.mqtt.buildDiscoveryPayloads();
    const availTopic = s.mqtt.availabilityTopic();
    const btn = payloads.find((p) => p.topic === 'homeassistant/button/garage_sync_now/config');
    expect(btn).toBeDefined();
    expect(payloads.find((p) => p.topic === 'homeassistant/sensor/garage_battery_voltage/config')?.payload.device_class).toBe('voltage');
    expect(payloads.find((p) => p.topic === 'homeassistant/sensor/garage_acc_connected/config')).toBeDefined();
    expect(payloads.find((p) => p.topic === 'homeassistant/sensor/garage_ssd_free_bytes/config')?.payload.device_class).toBe('data_size');
    expect(btn!.payload.command_topic).toBe('homeassistant/button/garage_sync_now/set');
    expect(btn!.payload.availability_topic).toBe(availTopic);
    for (const item of payloads) {
      expect(item.payload.availability_topic).toBe(availTopic);
      expect(item.payload.payload_available).toBe('online');
      expect(item.payload.payload_not_available).toBe('offline');
    }

    let triggered = 0;
    const unsub = s.hub.onSyncTrigger(() => (triggered += 1));
    expect(s.mqtt.handleCommandMessage('homeassistant/button/other/set')).toBe(false);
    expect(triggered).toBe(0);
    expect(s.mqtt.handleCommandMessage('homeassistant/button/garage_sync_now/set')).toBe(true);
    expect(triggered).toBe(1);
    unsub();

    const statuses: number[] = [];
    const unsubStatus = s.hub.onStatusChange((st) => statuses.push(st.pending_count));
    s.hub.updateStatus({ pending_count: 4 });
    expect(statuses).toEqual([4]);
    unsubStatus();

    s.mqtt.onModuleDestroy();
    s.db.onModuleDestroy();
  });

  it('returns empty search results when minSpeedKmh exceeds populated journey_summaries and keeps NULL camera_id summaries', () => {
    const s = makeStack();
    const dayDir = path.join(s.recDir, '2026-03-10');
    fs.mkdirSync(dayDir, { recursive: true });
    const gpx = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="43.6500" lon="-79.3800"><time>2026-03-10T10:00:00Z</time><speed>10</speed></trkpt>
      <trkpt lat="43.6550" lon="-79.3800"><time>2026-03-10T10:01:00Z</time><speed>12</speed></trkpt>
      <trkpt lat="43.6600" lon="-79.3800"><time>2026-03-10T10:02:00Z</time><speed>14</speed></trkpt>
    </trkseg></trk></gpx>`;
    const nowSec = Math.floor(Date.now() / 1000);
    const fNull = path.join(dayDir, '2026_0310_100000_0001F.MP4');
    const fCam1 = path.join(dayDir, '2026_0310_110000_0002F.MP4');
    fs.writeFileSync(fNull, Buffer.alloc(64));
    fs.writeFileSync(`${fNull}.gpx`, gpx);
    fs.writeFileSync(fCam1, Buffer.alloc(64));
    fs.writeFileSync(`${fCam1}.gpx`, gpx);

    const ins = s.db.sqlite.prepare(
      `INSERT INTO clip_index (path, basename, day_key, timestamp, camera, sequence, event_type, size_bytes, has_gpx, scanned_at, camera_id)
       VALUES (?, ?, '2026-03-10', ?, 'F', ?, 'normal', 64, 1, ?, ?)`,
    );
    ins.run(fNull, '2026_0310_100000_0001F.MP4', 1773136800, 1, nowSec, null);
    ins.run(fCam1, '2026_0310_110000_0002F.MP4', 1773140400, 2, nowSec, 1);

    s.archive.refreshDayJourneySummaries('2026-03-10');
    const camIds = s.db.sqlite
      .prepare("SELECT camera_id FROM journey_summaries WHERE day_key = '2026-03-10' ORDER BY camera_id IS NULL DESC, camera_id ASC")
      .all() as Array<{ camera_id: number | null }>;
    expect(camIds).toEqual([{ camera_id: null }, { camera_id: 1 }]);

    const fastRes = s.search.search({ minSpeedKmh: 250 });
    expect(fastRes.total_journeys).toBe(0);
    expect(fastRes.total_captures).toBe(0);

    s.db.onModuleDestroy();
  });

  it('filters All-Days QueueService.listPage() by driving, parking, and RO kind', () => {
    const s = makeStack();
    const nowSec = Math.floor(Date.now() / 1000);
    const ins = s.db.sqlite.prepare(
      `INSERT INTO download_queue (filename, source_dir, remote_size, recorded_at, camera, event_type, state, enqueued_at)
       VALUES (?, ?, 100, ?, 'F', ?, 'pending', ?)`,
    );
    ins.run('2026_0315_090000_0001F.MP4', '/DCIM/Movie/2026_0315_090000_0001F.MP4', nowSec, 'normal', nowSec);
    ins.run('2026_0315_090100_0002F.MP4', '/DCIM/Movie/Parking/2026_0315_090100_0002F.MP4', nowSec, 'parking', nowSec);
    ins.run('2026_0315_090200_0003F.MP4', '/DCIM/Movie/RO/2026_0315_090200_0003F.MP4', nowSec, 'normal', nowSec);

    expect(s.queue.listPage({}).total).toBe(3);
    expect(s.queue.listPage({ driving: false, parking: false, ro: true }).items.map((i) => i.filename)).toEqual(['2026_0315_090200_0003F.MP4']);
    expect(s.queue.listPage({ driving: false, parking: true, ro: false }).items.map((i) => i.filename)).toEqual(['2026_0315_090100_0002F.MP4']);
    expect(s.queue.listPage({ driving: true, parking: false, ro: false }).items.map((i) => i.filename)).toEqual(['2026_0315_090000_0001F.MP4']);
    expect(s.queue.listPage({ driving: false, parking: false, ro: false }).total).toBe(0);

    s.db.onModuleDestroy();
  });

  it('publishes camera telemetry on sync and fires low_voltage alert with cooldown', async () => {
    let voltage = '11.4';
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const cmd = u.searchParams.get('cmd');
      if (cmd === '3012') {
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end('<Function><String>A329S_V1.0_20260101</String></Function>');
        return;
      }
      if (cmd === '9344') {
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end(`<Function><Status>0</Status><Value>${voltage}</Value></Function>`);
        return;
      }
      if (cmd === '9345') {
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end('<Function><Status>0</Status><Value>1</Value></Function>');
        return;
      }
      if (cmd === '9326') {
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end('<Function><Status>0</Status><Value>128000000</Value></Function>');
        return;
      }
      if (cmd === '3014') {
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end('<Function><Cmd>2001</Cmd><Status>0</Status></Function>');
        return;
      }
      if (u.pathname === '/DCIM/Movie') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    servers.push(srv);
    const port = (srv.address() as AddressInfo).port;

    const s = makeStack({ ADDRESS: `127.0.0.1:${port}`, LOW_VOLTAGE_ALERT_V: 11.8 });
    const events: string[] = [];
    const notifySpy = {
      notifyEvent: async (ev: string) => {
        events.push(ev);
        return { webhook_sent: false, push_sent: 0 };
      },
    };
    (s.worker as unknown as { notify: typeof notifySpy }).notify = notifySpy;

    await s.worker.runCycle();
    expect(s.hub.lastState.camera_voltage_v).toBe(11.4);
    expect(s.hub.lastState.camera_acc_connected).toBe(true);
    expect(s.hub.lastState.camera_ssd_free_bytes).toBe(128000000);
    expect(events).toEqual(['low_voltage']);

    // Second cycle while still low must respect cooldown
    await s.worker.runCycle();
    expect(events).toEqual(['low_voltage']);

    // Recover by >= 0.3V resets cooldown, then dip again re-alerts
    voltage = '12.5';
    await s.worker.runCycle();
    voltage = '11.5';
    await s.worker.runCycle();
    expect(events).toEqual(['low_voltage', 'low_voltage']);

    s.db.onModuleDestroy();
  });
});
