import 'reflect-metadata';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../src/archive/archive.service.js';
import { CameraConnectionCoordinator } from '../src/cameras/coordinator.service.js';
import { SettingsService } from '../src/config/settings.service.js';
import { DbService } from '../src/db/db.service.js';
import { GeocodeService } from '../src/gps/geocode.service.js';
import { HubService } from '../src/hub/hub.service.js';
import { LogsService } from '../src/logs/logs.service.js';
import { DeriveService } from '../src/media/derive.service.js';
import { NovatekService } from '../src/novatek/novatek.service.js';
import { AuthService } from '../src/auth/auth.service.js';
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

function box(type: string, payload: Buffer): Buffer {
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32BE(payload.length + 8, 0);
  hdr.write(type, 4, 'latin1');
  return Buffer.concat([hdr, payload]);
}

function makeGpsFreeAtom(second: number, speedKnots: number): Buffer {
  const rec = Buffer.alloc(44);
  rec.writeUInt32LE(12, 0);
  rec.writeUInt32LE(0, 4);
  rec.writeUInt32LE(second, 8);
  rec.writeUInt32LE(2026, 12);
  rec.writeUInt32LE(3, 16);
  rec.writeUInt32LE(15, 20);
  rec.write('A', 24, 'latin1');
  rec.write('N', 25, 'latin1');
  rec.write('W', 26, 'latin1');
  rec.writeFloatLE(4339.188, 28);
  rec.writeFloatLE(7922.992, 32);
  rec.writeFloatLE(speedKnots, 36);
  rec.writeFloatLE(90, 40);
  return box('free', Buffer.concat([Buffer.from('GPS '), rec]));
}

function buildBrakingMp4(): Buffer {
  const ftyp = box('ftyp', Buffer.alloc(8));
  const atoms = [makeGpsFreeAtom(0, 38.88), makeGpsFreeAtom(1, 25.0), makeGpsFreeAtom(2, 12.0)];
  const idx = Buffer.alloc(atoms.length * 8);
  let off = ftyp.length;
  for (let i = 0; i < atoms.length; i++) {
    idx.writeUInt32BE(off, i * 8);
    idx.writeUInt32BE(atoms[i].length, i * 8 + 4);
    off += atoms[i].length;
  }
  return Buffer.concat([ftyp, ...atoms, box('moov', box('gps ', idx))]);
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

describe('SyncWorker GPS triage, DELETE_AFTER_DOWNLOAD & .import-staging recovery', () => {
  it('holds newest clip while recording, triages braking anomaly without excluded locations, downloads, extracts GPX, and deletes via 4003', async () => {
    const frontBytes = buildBrakingMp4();
    const rearBytes = Buffer.alloc(256, 0x55);
    const newestBytes = Buffer.alloc(256, 0x77);
    const deletedPaths: string[] = [];

    const files: Record<string, Buffer> = {
      '/DCIM/Movie/2026_0315_120000_0001F.MP4': frontBytes,
      '/DCIM/Movie/2026_0315_120000_0002R.MP4': rearBytes,
      '/DCIM/Movie/2026_0315_120500_0003F.MP4': newestBytes,
    };

    const server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const cmd = u.searchParams.get('cmd');
      if (cmd === '3014') {
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end('<Function><Cmd>2001</Cmd><Status>1</Status></Function>');
        return;
      }
      if (cmd === '4003') {
        const target = u.searchParams.get('str') ?? '';
        deletedPaths.push(target);
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end('<Function><Cmd>4003</Cmd><Status>0</Status></Function>');
        return;
      }
      if (u.pathname === '/DCIM/Movie') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(
          Object.keys(files)
            .map((fp) => `<a href="${fp}"><b>${path.basename(fp)}</b></a><td align=right>1.00 MB`)
            .join('\n'),
        );
        return;
      }
      if (u.pathname === '/DCIM/Movie/Parking' || u.pathname === '/DCIM/Movie/RO') {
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
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'content-length': String(data.length) });
        res.end();
        return;
      }
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d+)-(\d+)$/.exec(range);
        if (m) {
          const s = Number(m[1]);
          const e = Math.min(data.length - 1, Number(m[2]));
          res.writeHead(206, {
            'content-range': `bytes ${s}-${e}/${data.length}`,
            'content-length': String(e - s + 1),
          });
          res.end(data.subarray(s, e + 1));
          return;
        }
      }
      res.writeHead(200, { 'content-length': String(data.length) });
      res.end(data);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;

    const cfgDir = makeTmpDir('viofosync-sw-cfg-');
    const recDir = makeTmpDir('viofosync-sw-rec-');
    fs.writeFileSync(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({
        ADDRESS: `127.0.0.1:${port}`,
        PRIMARY_GPS_TRIAGE: true,
        LOCATIONS: [],
        GPS_EXTRACT: true,
        DELETE_AFTER_DOWNLOAD: true,
        DELETE_RO_AFTER_DOWNLOAD: false,
        ANOMALY_BRAKE_G: -0.45,
        ENABLE_SCHEDULED_SYNC: false,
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
    const coord = new CameraConnectionCoordinator();
    const novatek = new NovatekService(coord);
    const storage = new StorageService(settings, db);
    const derive = new DeriveService(settings, db);
    const geocode = new GeocodeService(db, settings, logs);
    const camerasStub = { getDefaultId: () => 1 } as never;
    const notifyStub = { notifyEvent: async () => ({ webhook_sent: false, push_sent: 0 }) } as never;
    const archive = new ArchiveService(db, settings, hub, derive, geocode, camerasStub);
    const queue = new QueueService(db, settings, hub);
    const worker = new SyncWorkerService(settings, db, queue, archive, storage, novatek, coord, hub, logs, notifyStub);
    const progressEvents: Array<{ speed_bps: number; eta_s: number | null }> = [];
    const activeStatesDuringQueueChanged: Array<{ active_file: string | null; downloading_rows: number }> = [];
    const origBroadcast = hub.broadcast.bind(hub);
    hub.broadcast = (ev) => {
      if (ev.type === 'item_progress') progressEvents.push(ev.data);
      if (ev.type === 'queue_changed') {
        const cnt = (db.sqlite.prepare("SELECT COUNT(*) AS n FROM download_queue WHERE state = 'downloading'").get() as { n: number }).n;
        activeStatesDuringQueueChanged.push({ active_file: hub.lastState.active_file, downloading_rows: cnt });
      }
      origBroadcast(ev);
    };

    await worker.runCycle();
    expect(progressEvents.length).toBeGreaterThanOrEqual(1);
    expect(progressEvents[0].speed_bps).toBeGreaterThan(0);
    expect(progressEvents[0].eta_s).not.toBeNull();
    expect(activeStatesDuringQueueChanged.some((s) => s.active_file !== null && s.downloading_rows === 1)).toBe(true);
    expect(hub.lastState.active_file).toBeNull();

    // Newest clip held while recording (2001=1)
    const newestRow = db.sqlite
      .prepare("SELECT state FROM download_queue WHERE filename = '2026_0315_120500_0003F.MP4'")
      .get() as { state: string };
    expect(newestRow.state).toBe('pending');

    // Braking anomaly detected WITHOUT excluded locations & sibling priority boosted
    const anomalies = db.sqlite.prepare('SELECT kind, peak_g FROM clip_anomalies').all() as Array<{
      kind: string;
      peak_g: number;
    }>;
    expect(anomalies.length).toBeGreaterThanOrEqual(1);
    expect(anomalies[0].kind).toBe('hard_brake');

    const rearRow = db.sqlite
      .prepare("SELECT state, priority FROM download_queue WHERE filename = '2026_0315_120000_0002R.MP4'")
      .get() as { state: string; priority: number };
    expect(rearRow.priority).toBeGreaterThanOrEqual(50);
    expect(rearRow.state).toBe('gone');

    // Local clip + .gpx extracted
    const localFront = path.join(recDir, '2026-03-15', '2026_0315_120000_0001F.MP4');
    expect(fs.existsSync(localFront)).toBe(true);
    expect(fs.existsSync(`${localFront}.gpx`)).toBe(true);

    // Verified 4003 remote delete called ONLY for finalized older clips using drive path format
    expect(deletedPaths.sort()).toEqual([
      'A:\\DCIM\\Movie\\2026_0315_120000_0001F.MP4',
      'A:\\DCIM\\Movie\\2026_0315_120000_0002R.MP4',
    ]);

    db.onModuleDestroy();
  });

  it('recovers complete MP4s from .import-staging and deletes orphaned .part files', () => {
    const cfgDir = makeTmpDir('viofosync-stg-cfg-');
    const recDir = makeTmpDir('viofosync-stg-rec-');
    process.env.CONFIG_DIR = cfgDir;
    process.env.RECORDINGS = recDir;
    process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

    const staging = path.join(recDir, '.import-staging');
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, '2026_0315_150000_0009F.MP4'), Buffer.alloc(320, 0x11));
    fs.writeFileSync(path.join(staging, '2026_0315_150100_0010F.MP4.part'), Buffer.alloc(100, 0x22));

    const settings = new SettingsService();
    const db = new DbService();
    const auth = new AuthService(settings);
    const hub = new HubService(auth);
    const logs = new LogsService(db, hub);
    const derive = new DeriveService(settings, db);
    const geocode = new GeocodeService(db, settings, logs);
    const camerasStub = { getDefaultId: () => 1 } as never;
    const archive = new ArchiveService(db, settings, hub, derive, geocode, camerasStub);

    const recovered = archive.recoverStaging();
    expect(recovered).toBe(1);
    expect(fs.existsSync(path.join(staging, '2026_0315_150100_0010F.MP4.part'))).toBe(false);
    expect(fs.existsSync(path.join(recDir, '2026-03-15', '2026_0315_150000_0009F.MP4'))).toBe(true);

    const scanRes = archive.scan();
    expect(scanRes.indexed).toBe(1);
    const rows = db.sqlite.prepare('SELECT basename FROM clip_index').all() as Array<{ basename: string }>;
    expect(rows).toEqual([{ basename: '2026_0315_150000_0009F.MP4' }]);

    db.onModuleDestroy();
  });

  it('skips sibling rear clips on geofence exclusion and rejects truncated downloads', async () => {
    const frontBytes = buildBrakingMp4();
    const rearBytes = Buffer.alloc(256, 0x55);
    const truncBytes = Buffer.alloc(128, 0x33);

    const files: Record<string, Buffer> = {
      '/DCIM/Movie/2026_0315_120000_0001F.MP4': frontBytes,
      '/DCIM/Movie/2026_0315_120001_0002R.MP4': rearBytes,
      '/DCIM/Movie/2026_0315_130000_0003R.MP4': truncBytes,
    };

    const server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (u.searchParams.get('cmd') === '3014') {
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end('<Function><Cmd>2001</Cmd><Status>0</Status></Function>');
        return;
      }
      if (u.pathname === '/DCIM/Movie') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(
          Object.keys(files)
            .map((fp) => `<a href="${fp}"><b>${path.basename(fp)}</b></a><td align=right>1.00 MB`)
            .join('\n'),
        );
        return;
      }
      if (u.pathname === '/DCIM/Movie/Parking' || u.pathname === '/DCIM/Movie/RO') {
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
      if (req.method === 'HEAD') {
        const reportedLen = u.pathname.endsWith('0003R.MP4') ? 512 : data.length;
        res.writeHead(200, { 'content-length': String(reportedLen) });
        res.end();
        return;
      }
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d+)-(\d+)$/.exec(range);
        if (m) {
          const s = Number(m[1]);
          const e = Math.min(data.length - 1, Number(m[2]));
          res.writeHead(206, { 'content-range': `bytes ${s}-${e}/${data.length}`, 'content-length': String(e - s + 1) });
          res.end(data.subarray(s, e + 1));
          return;
        }
      }
      res.writeHead(200, { 'content-length': String(data.length) });
      res.end(data);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;

    const cfgDir = makeTmpDir('viofosync-geo-cfg-');
    const recDir = makeTmpDir('viofosync-geo-rec-');
    fs.writeFileSync(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({
        ADDRESS: `127.0.0.1:${port}`,
        PRIMARY_GPS_TRIAGE: true,
        LOCATIONS: [{ name: 'Home', lat: 43.6531, lon: -79.3832, radius_m: 300, exclude_recordings: true, is_home: true }],
        ENABLE_SCHEDULED_SYNC: false,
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
    const coord = new CameraConnectionCoordinator();
    const novatek = new NovatekService(coord);
    const storage = new StorageService(settings, db);
    const derive = new DeriveService(settings, db);
    const geocode = new GeocodeService(db, settings, logs);
    const archive = new ArchiveService(db, settings, hub, derive, geocode, { getDefaultId: () => 1 } as never);
    const queue = new QueueService(db, settings, hub);
    const worker = new SyncWorkerService(
      settings, db, queue, archive, storage, novatek, coord, hub, logs,
      { notifyEvent: async () => ({ webhook_sent: false, push_sent: 0 }) } as never,
    );

    await worker.runCycle();

    const frontRow = db.sqlite.prepare("SELECT state, skip_reason FROM download_queue WHERE filename = '2026_0315_120000_0001F.MP4'").get() as { state: string; skip_reason: string };
    const rearRow = db.sqlite.prepare("SELECT state, skip_reason FROM download_queue WHERE filename = '2026_0315_120001_0002R.MP4'").get() as { state: string; skip_reason: string };
    expect(frontRow).toEqual({ state: 'skipped', skip_reason: 'geofence' });
    expect(rearRow).toEqual({ state: 'skipped', skip_reason: 'geofence' });

    const truncRow = db.sqlite.prepare("SELECT state, last_error FROM download_queue WHERE filename = '2026_0315_130000_0003R.MP4'").get() as { state: string; last_error: string };
    expect(truncRow.state).toBe('failed');
    expect(truncRow.last_error).toContain('incomplete download');
    expect(fs.existsSync(path.join(recDir, '2026-03-15', '2026_0315_130000_0003R.MP4'))).toBe(false);

    db.onModuleDestroy();
  });

  it('rejects import path traversal outside allowed directories', async () => {
    const { ImportsController } = await import('../src/imports/imports.controller.js');
    const cfgDir = makeTmpDir('viofosync-imp-cfg-');
    const recDir = makeTmpDir('viofosync-imp-rec-');
    process.env.CONFIG_DIR = cfgDir;
    process.env.RECORDINGS = recDir;
    const settings = new SettingsService();
    const ctrl = new ImportsController(settings, {} as never, {} as never, {} as never);
    await expect(ctrl.scan({ path: '/etc' })).rejects.toThrow(/outside allowed directories/);
    await expect(ctrl.scan({ path: path.join(recDir, '..', 'escape') })).rejects.toThrow(/outside allowed directories/);
  });

  it('disarms cmd=3007 on sync start and powers off camera after primary sync completes with zero remaining work', async () => {
    const clipBytes = Buffer.alloc(128, 0x42);
    const files: Record<string, Buffer> = { '/DCIM/Movie/2026_0315_120000_0001R.MP4': clipBytes };
    const cmdsSent: string[] = [];
    let autoPowerOffFlag = 1;
    let recordFlag = 1;
    let wifiBand = 2;
    let fail3007Arm = false;
    let fail2001Stop = false;
    let truncateFile = false;

    const server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const cmd = u.searchParams.get('cmd');
      const par = u.searchParams.get('par');
      if (cmd) {
        cmdsSent.push(par !== null ? `${cmd}=${par}` : cmd);
        if (cmd === '3014') {
          res.writeHead(200, { 'content-type': 'text/xml' });
          res.end(
            `<Function><Cmd>2001</Cmd><Status>${recordFlag}</Status><Cmd>3007</Cmd><Status>${autoPowerOffFlag}</Status><Cmd>8201</Cmd><Status>${wifiBand}</Status></Function>`,
          );
          return;
        }
        if (cmd === '3007') {
          if (par === '1' && fail3007Arm) {
            res.writeHead(200, { 'content-type': 'text/xml' });
            res.end('<Function><Cmd>3007</Cmd><Status>-1</Status></Function>');
            return;
          }
          autoPowerOffFlag = Number(par ?? 0);
        } else if (cmd === '2001') {
          if (par === '0' && fail2001Stop) {
            res.writeHead(200, { 'content-type': 'text/xml' });
            res.end('<Function><Cmd>2001</Cmd><Status>-1</Status></Function>');
            return;
          }
          recordFlag = Number(par ?? 0);
        } else if (cmd === '8201') {
          wifiBand = Number(par ?? 0);
        }
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end(`<Function><Cmd>${cmd}</Cmd><Status>0</Status></Function>`);
        return;
      }
      if (u.pathname === '/DCIM/Movie') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<a href="/DCIM/Movie/2026_0315_120000_0001R.MP4"><b>2026_0315_120000_0001R.MP4</b></a><td align=right>128 B`);
        return;
      }
      if (u.pathname === '/DCIM/Movie/Parking' || u.pathname === '/DCIM/Movie/RO') {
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
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'content-length': String(truncateFile ? 256 : data.length) });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-length': String(data.length) });
      res.end(data);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    const addr = `127.0.0.1:${port}`;

    const cfgDir = makeTmpDir('viofosync-po-cfg-');
    const recDir = makeTmpDir('viofosync-po-rec-');
    fs.writeFileSync(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({
        ADDRESS: addr,
        ENABLE_SCHEDULED_SYNC: false,
        AUTO_POWER_OFF_AFTER_SYNC: false,
        GPS_EXTRACT: false,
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
    const coord = new CameraConnectionCoordinator();
    const novatek = new NovatekService(coord);
    const storage = new StorageService(settings, db);
    const derive = new DeriveService(settings, db);
    const geocode = new GeocodeService(db, settings, logs);
    const archive = new ArchiveService(db, settings, hub, derive, geocode, { getDefaultId: () => 1 } as never);
    const queue = new QueueService(db, settings, hub);
    const worker = new SyncWorkerService(
      settings, db, queue, archive, storage, novatek, coord, hub, logs,
      { notifyEvent: async () => ({ webhook_sent: false, push_sent: 0 }) } as never,
    );

    // 1. Disarms leftover 3007=1 even when AUTO_POWER_OFF_AFTER_SYNC is false
    await worker.runCycle();
    expect(cmdsSent).toContain('3007=0');
    expect(cmdsSent).not.toContain('3007=1');
    expect(cmdsSent).not.toContain('8201=0');
    expect(autoPowerOffFlag).toBe(0);
    expect(hub.lastState.dashcam_online).toBe(true);

    // 2. When AUTO_POWER_OFF_AFTER_SYNC is true and retryable failed clip remains, skips power-off
    cmdsSent.length = 0;
    recordFlag = 0;
    truncateFile = true;
    fs.rmSync(path.join(recDir, '2026-03-15', '2026_0315_120000_0001R.MP4'), { force: true });
    db.sqlite.prepare("DELETE FROM download_queue").run();
    settings.update({ AUTO_POWER_OFF_AFTER_SYNC: true });
    await worker.runCycle();
    expect(cmdsSent).not.toContain('3007=1');
    expect(cmdsSent).not.toContain('8201=0');
    const failedRow = db.sqlite.prepare("SELECT state FROM download_queue WHERE filename = '2026_0315_120000_0001R.MP4'").get() as { state: string };
    expect(failedRow.state).toBe('failed');

    // 3. When all eligible clips finish downloading, runs 3007=1 -> 2001=0 -> 8201=0 and marks offline
    cmdsSent.length = 0;
    truncateFile = false;
    fs.rmSync(path.join(recDir, '2026-03-15', '2026_0315_120000_0001R.MP4'), { force: true });
    db.sqlite.prepare("DELETE FROM download_queue").run();
    recordFlag = 0;
    autoPowerOffFlag = 0;
    wifiBand = 2;
    await worker.runCycle();
    expect(fs.existsSync(path.join(recDir, '2026-03-15', '2026_0315_120000_0001R.MP4'))).toBe(true);
    const seq = cmdsSent.filter((c) => c === '3007=1' || c === '2001=0' || c === '8201=0');
    expect(seq).toEqual(['3007=1', '2001=0', '8201=0']);
    expect(hub.lastState.dashcam_online).toBe(false);
    expect(hub.lastState.phase).toContain('auto power-off armed');

    // 4. powerOffCamera aborts safely on 3007=1 failure and rolls back 3007=0 on 2001=0 failure
    cmdsSent.length = 0;
    fail3007Arm = true;
    const armFail = await novatek.powerOffCamera(addr);
    expect(armFail.ok).toBe(false);
    expect(cmdsSent).toEqual(['3007=1']);

    cmdsSent.length = 0;
    fail3007Arm = false;
    fail2001Stop = true;
    const stopFail = await novatek.powerOffCamera(addr);
    expect(stopFail.ok).toBe(false);
    expect(cmdsSent).toEqual(['3007=1', '2001=0', '3007=0']);
    expect(autoPowerOffFlag).toBe(0);

    db.onModuleDestroy();
  });

  it('aborts active downloads cleanly on beginCameraDelete and skip without marking failed, and skips held/gone clips', async () => {
    let signalFirstDownloadStarted!: () => void;
    const firstDownloadStarted = new Promise<void>((resolve) => {
      signalFirstDownloadStarted = resolve;
    });
    let signalSkipDownloadStarted!: () => void;
    const skipDownloadStarted = new Promise<void>((resolve) => {
      signalSkipDownloadStarted = resolve;
    });
    const smallData = Buffer.alloc(128, 0xaa);

    const server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (u.searchParams.get('cmd') === '3014') {
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end('<Function><Cmd>2001</Cmd><Status>0</Status></Function>');
        return;
      }
      if (u.pathname === '/DCIM/Movie') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end([
          '<a href="/DCIM/Movie/2026_0315_120000_0001R.MP4"><b>2026_0315_120000_0001R.MP4</b></a><td align=right>1024 B',
          '<a href="/DCIM/Movie/2026_0315_115900_0002R.MP4"><b>2026_0315_115900_0002R.MP4</b></a><td align=right>1024 B',
          '<a href="/DCIM/Movie/2026_0315_115800_0003R.MP4"><b>2026_0315_115800_0003R.MP4</b></a><td align=right>128 B',
        ].join('\n'));
        return;
      }
      if (u.pathname === '/DCIM/Movie/Parking' || u.pathname === '/DCIM/Movie/RO') {
        res.writeHead(404);
        res.end();
        return;
      }
      if (u.pathname.endsWith('0001R.MP4') || u.pathname.endsWith('0002R.MP4')) {
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'content-length': '1024' });
          res.end();
          return;
        }
        res.writeHead(200, { 'content-length': '1024' });
        res.write(Buffer.alloc(64, 0x11));
        if (u.pathname.endsWith('0001R.MP4')) signalFirstDownloadStarted();
        else signalSkipDownloadStarted();
        const hold = setInterval(() => {
          if (res.destroyed) clearInterval(hold);
        }, 50);
        res.on('close', () => clearInterval(hold));
        return;
      }
      if (u.pathname.endsWith('0003R.MP4')) {
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'content-length': String(smallData.length) });
          res.end();
          return;
        }
        res.writeHead(200, { 'content-length': String(smallData.length) });
        res.end(smallData);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;

    const cfgDir = makeTmpDir('viofosync-abort-cfg-');
    const recDir = makeTmpDir('viofosync-abort-rec-');
    fs.writeFileSync(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({ ADDRESS: `127.0.0.1:${port}`, ENABLE_SCHEDULED_SYNC: false, GPS_EXTRACT: false }),
    );
    process.env.CONFIG_DIR = cfgDir;
    process.env.RECORDINGS = recDir;
    process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

    const settings = new SettingsService();
    const db = new DbService();
    const auth = new AuthService(settings);
    const hub = new HubService(auth);
    const logs = new LogsService(db, hub);
    const coord = new CameraConnectionCoordinator();
    const novatek = new NovatekService(coord);
    const storage = new StorageService(settings, db);
    const derive = new DeriveService(settings, db);
    const geocode = new GeocodeService(db, settings, logs);
    const archive = new ArchiveService(db, settings, hub, derive, geocode, { getDefaultId: () => 1 } as never);
    const queue = new QueueService(db, settings, hub);
    const worker = new SyncWorkerService(
      settings, db, queue, archive, storage, novatek, coord, hub, logs,
      { notifyEvent: async () => ({ webhook_sent: false, push_sent: 0 }) } as never,
    );

    const cyclePromise = worker.runCycle();
    await firstDownloadStarted;

    // Abort 0001R as deleted; worker should clean .part, not mark failed, move to 0002R
    const abortedForDelete = await worker.beginCameraDelete(['2026_0315_120000_0001R.MP4']);
    expect(abortedForDelete).toBe(true);
    const row1 = db.sqlite
      .prepare("SELECT state, attempts FROM download_queue WHERE filename = '2026_0315_120000_0001R.MP4'")
      .get() as { state: string; attempts: number };
    expect(row1).toEqual({ state: 'pending', attempts: 0 });
    expect(fs.existsSync(path.join(recDir, '2026-03-15', '2026_0315_120000_0001R.MP4.part'))).toBe(false);
    // Simulate controller marking it gone before releasing the hold
    db.sqlite.prepare("UPDATE download_queue SET state = 'gone' WHERE filename = '2026_0315_120000_0001R.MP4'").run();
    worker.endCameraDelete(['2026_0315_120000_0001R.MP4']);

    // Wait for worker to pick up 0002R, then abort it as skipped
    await skipDownloadStarted;
    const abortedForSkip = await worker.cancelActiveDownloadIfMatching(['2026_0315_115900_0002R.MP4'], 'skipped');
    expect(abortedForSkip).toBe(true);

    await cyclePromise;

    const row2 = db.sqlite
      .prepare("SELECT state, skip_reason, attempts FROM download_queue WHERE filename = '2026_0315_115900_0002R.MP4'")
      .get() as { state: string; skip_reason: string | null; attempts: number };
    expect(row2).toEqual({ state: 'skipped', skip_reason: 'user', attempts: 0 });

    const row3 = db.sqlite
      .prepare("SELECT state FROM download_queue WHERE filename = '2026_0315_115800_0003R.MP4'")
      .get() as { state: string };
    expect(row3.state).toBe('done');
    expect(fs.existsSync(path.join(recDir, '2026-03-15', '2026_0315_115800_0003R.MP4'))).toBe(true);

    db.onModuleDestroy();
  });
});
