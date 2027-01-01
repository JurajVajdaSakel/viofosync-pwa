import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthService } from '../src/auth/auth.service.js';
import { SettingsService } from '../src/config/settings.service.js';
import { DbService } from '../src/db/db.service.js';
import { HubService } from '../src/hub/hub.service.js';
import { createApp } from '../src/main.js';
import { QueueService } from '../src/queue/queue.service.js';

const tmpDirs: string[] = [];
let activeApp: NestFastifyApplication | null = null;

function extractCookie(setCookie: string | string[] | undefined): string {
  if (!setCookie) return '';
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first.split(';')[0];
}

function setupQueue() {
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'viofosync-qf-cfg-'));
  const recDir = fs.mkdtempSync(path.join(os.tmpdir(), 'viofosync-qf-rec-'));
  tmpDirs.push(cfgDir, recDir);
  process.env.CONFIG_DIR = cfgDir;
  process.env.RECORDINGS = recDir;
  process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

  const settings = new SettingsService();
  const db = new DbService();
  const auth = new AuthService(settings);
  const hub = new HubService(auth);
  const queue = new QueueService(db, settings, hub);
  return { db, hub, queue };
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

describe('QueueService state filtering, sorting, summary & day breakdown', () => {
  it('filters and sorts actionable/pending/failed/skipped/completed items and never truncates behind done/gone history', () => {
    const { db, queue } = setupQueue();
    const now = Math.floor(Date.now() / 1000);
    const ins = db.sqlite.prepare(
      `INSERT INTO download_queue
        (filename, source_dir, remote_size, recorded_at, camera, event_type, state, priority, attempts, last_error, enqueued_at, started_at, finished_at, skip_reason, requested_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    // Seed newer done/gone rows that would bury pending/failed items if sorted purely by recorded_at
    ins.run('2026_1230_155000_0010F.MP4', '/DCIM/Movie/2026_1230_155000_0010F.MP4', 1000, now - 10, 'F', 'normal', 'done', 0, 0, null, now, now - 9, now - 5, null, null);
    ins.run('2026_1230_154900_0009R.MP4', '/DCIM/Movie/2026_1230_154900_0009R.MP4', 500, now - 20, 'R', 'normal', 'gone', 0, 0, null, now, now - 19, now - 15, null, null);
    // Older done clip from yesterday (should not count toward done_today)
    ins.run('2026_1228_100000_0001F.MP4', '/DCIM/Movie/2026_1228_100000_0001F.MP4', 800, now - 172800, 'F', 'normal', 'done', 0, 0, null, now, null, now - 172700, null, null);

    // Actionable items
    ins.run('2026_1230_154000_0005F.MP4', '/DCIM/Movie/2026_1230_154000_0005F.MP4', 4000, now - 600, 'F', 'normal', 'downloading', 0, 0, null, now, now - 2, null, null, null);
    ins.run('2026_1230_153000_0004F.MP4', '/DCIM/Movie/RO/2026_1230_153000_0004F.MP4', 2000, now - 1200, 'F', 'event', 'failed', 0, 2, 'Timeout after 30s', now, null, null, null, null);
    ins.run('2026_1229_120000_0003F.MP4', '/DCIM/Movie/Parking/2026_1229_120000_0003F.MP4', 6000, now - 86400, 'PF', 'parking', 'pending', 5, 0, null, now, null, null, null, null);
    ins.run('2026_1229_110000_0002R.MP4', '/DCIM/Movie/2026_1229_110000_0002R.MP4', 3000, now - 90000, 'R', 'normal', 'pending', 20, 0, null, now, null, null, null, now - 10);
    ins.run('2026_1229_100000_0001R.MP4', '/DCIM/Movie/2026_1229_100000_0001R.MP4', 1500, now - 93600, 'R', 'normal', 'skipped', 0, 0, null, now, null, null, 'geofence', null);

    // Actionable tab: downloading -> failed -> pending (priority DESC), truncated to perPage=2 still returns downloading & failed first
    const top2 = queue.listPage({ state: 'actionable', sort: 'order', perPage: 2 });
    expect(top2.total).toBe(4);
    expect(top2.items.map((i) => i.filename)).toEqual([
      '2026_1230_154000_0005F.MP4',
      '2026_1230_153000_0004F.MP4',
    ]);

    const actionableAll = queue.listPage({ state: 'actionable', sort: 'order' });
    expect(actionableAll.items.map((i) => i.state)).toEqual([
      'downloading',
      'failed',
      'pending',
      'pending',
    ]);
    expect(actionableAll.items[2].filename).toBe('2026_1229_110000_0002R.MP4');

    // Sort modes keep downloading pinned first
    const largest = queue.listPage({ state: 'actionable', sort: 'largest' });
    expect(largest.items.map((i) => i.filename)).toEqual([
      '2026_1230_154000_0005F.MP4',
      '2026_1229_120000_0003F.MP4',
      '2026_1229_110000_0002R.MP4',
      '2026_1230_153000_0004F.MP4',
    ]);

    // Pending / Failed / Skipped / Completed filters
    expect(queue.listPage({ state: 'pending' }).total).toBe(2);
    expect(queue.listPage({ state: 'downloading' }).total).toBe(1);
    expect(queue.listPage({ state: 'failed' }).items.map((i) => i.last_error)).toEqual(['Timeout after 30s']);
    expect(queue.listPage({ state: 'skipped' }).items.map((i) => i.skip_reason)).toEqual(['geofence']);
    expect(queue.listPage({ state: 'completed' }).total).toBe(3);

    // Held filter under no_parking scope catches only unrequested parking pending clip
    const heldPage = queue.listPage({ state: 'pending', heldOnly: true, scope: 'no_parking' });
    expect(heldPage.items.map((i) => i.filename)).toEqual(['2026_1229_120000_0003F.MP4']);

    // Literal underscore matching & NaN pagination guard
    ins.run('2026X1230_154000_0099F.MP4', '/DCIM/Movie/2026X1230_154000_0099F.MP4', 100, now - 5, 'F', 'normal', 'pending', 0, 0, null, now, null, null, null, null);
    const literalSearch = queue.listPage({ search: '2026_1230' });
    expect(literalSearch.items.some((i) => i.filename.startsWith('2026X1230'))).toBe(false);
    expect(literalSearch.items.every((i) => i.filename.includes('2026_1230'))).toBe(true);
    const badPage = queue.listPage({ page: Number('abc'), perPage: Number('xyz'), state: 'pending' });
    expect(badPage.page).toBe(1);
    expect(badPage.per_page).toBe(100);
    expect(badPage.items.length).toBe(3);

    // Summary counts & active_item resolution (independent of search/kind filters)
    const summary = queue.getSummary({ scope: 'no_parking', otherScope: 'everything' });
    expect(summary).toMatchObject({
      total: 9,
      actionable: 5,
      downloading: 1,
      pending: 3,
      pending_bytes: 4000 + 6000 + 3000 + 100,
      held: 1,
      failed: 1,
      skipped: 1,
      done: 2,
      done_today: 2,
      gone: 1,
      completed: 3,
    });
    expect(summary.active_item?.filename).toBe('2026_1230_154000_0005F.MP4');

    const filteredSummary = queue.getSummary({ search: 'no_match_zzz', driving: false, scope: 'no_parking' });
    expect(filteredSummary.total).toBe(0);
    expect(filteredSummary.active_item?.filename).toBe('2026_1230_154000_0005F.MP4');

    // Day summaries include downloading, pending, held, failed, skipped, gone, pending_bytes
    const days = queue.listDays({ scope: 'no_parking' });
    const day30 = days.find((d) => d.day === '2026-12-30')!;
    expect(day30).toMatchObject({
      day: '2026-12-30',
      total: 4,
      downloading: 1,
      pending: 0,
      held: 0,
      failed: 1,
      done: 1,
      gone: 1,
      skipped: 0,
      pending_bytes: 4000,
    });
    const day29 = days.find((d) => d.day === '2026-12-29')!;
    expect(day29.held).toBe(1);

    // Day items respect state & sort
    const day29Pending = queue.listDayItems({ day: '2026-12-29', state: 'pending', sort: 'largest' });
    expect(day29Pending.map((i) => i.filename)).toEqual([
      '2026_1229_120000_0003F.MP4',
      '2026_1229_110000_0002R.MP4',
    ]);

    db.onModuleDestroy();
  });

  it('resolves active_item fallback by activeFilename when downloading row is absent', () => {
    const { db, queue } = setupQueue();
    const now = Math.floor(Date.now() / 1000);
    db.sqlite
      .prepare(
        `INSERT INTO download_queue (filename, source_dir, remote_size, recorded_at, camera, event_type, state, enqueued_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('2026_1230_120000_0001F.MP4', '/DCIM/Movie/2026_1230_120000_0001F.MP4', 1234, now, 'F', 'normal', 'pending', now);

    const summary = queue.getSummary({ activeFilename: '2026_1230_120000_0001F.MP4' });
    expect(summary.active_item?.filename).toBe('2026_1230_120000_0001F.MP4');
    db.onModuleDestroy();
  });

  it('serves /api/queue, /api/queue/summary, /api/queue/days, and /api/queue/day/:day via Fastify query parsing', async () => {
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'viofosync-qhttp-cfg-'));
    const recDir = fs.mkdtempSync(path.join(os.tmpdir(), 'viofosync-qhttp-rec-'));
    tmpDirs.push(cfgDir, recDir);
    process.env.CONFIG_DIR = cfgDir;
    process.env.RECORDINGS = recDir;
    process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

    activeApp = await createApp();
    await activeApp.init();
    await activeApp.getHttpAdapter().getInstance().ready();

    const setupRes = await activeApp.inject({
      method: 'POST',
      url: '/setup',
      payload: {
        address: '192.168.10.20',
        password: 'queue-http-password-123',
        confirm: 'queue-http-password-123',
        scope: 'no_parking',
      },
    });
    expect(setupRes.statusCode).toBe(201);
    const cookie = extractCookie(setupRes.headers['set-cookie']);

    const db = activeApp.get(DbService);
    const hub = activeApp.get(HubService);
    const now = Math.floor(Date.now() / 1000);
    hub.updateStatus({ dashcam_online: true, source: 'primary' });

    const ins = db.sqlite.prepare(
      `INSERT INTO download_queue
        (filename, source_dir, remote_size, recorded_at, camera, event_type, state, priority, attempts, last_error, enqueued_at, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    ins.run('2026_1230_140000_0001F.MP4', '/DCIM/Movie/2026_1230_140000_0001F.MP4', 1000, now - 60, 'F', 'normal', 'downloading', 0, 0, null, now, now - 5);
    ins.run('2026_1230_130000_0002F.MP4', '/DCIM/Movie/Parking/2026_1230_130000_0002F.MP4', 2000, now - 120, 'PF', 'parking', 'pending', 0, 0, null, now, null);
    ins.run('2026_1230_120000_0003F.MP4', '/DCIM/Movie/2026_1230_120000_0003F.MP4', 3000, now - 180, 'F', 'normal', 'failed', 0, 2, 'Reset', now, null);
    ins.run('2026_1230_110000_0004F.MP4', '/DCIM/Movie/2026_1230_110000_0004F.MP4', 4000, now - 240, 'F', 'normal', 'done', 0, 0, null, now, null);

    const listRes = await activeApp.inject({
      method: 'GET',
      url: '/api/queue?state=actionable&sort=order&page=abc',
      headers: { cookie },
    });
    expect(listRes.statusCode).toBe(200);
    const listBody = listRes.json() as { page: number; total: number; items: Array<{ state: string }> };
    expect(listBody.page).toBe(1);
    expect(listBody.total).toBe(3);
    expect(listBody.items.map((i) => i.state)).toEqual(['downloading', 'failed', 'pending']);

    const heldRes = await activeApp.inject({
      method: 'GET',
      url: '/api/queue?state=pending&held_only=true',
      headers: { cookie },
    });
    expect(heldRes.statusCode).toBe(200);
    expect((heldRes.json() as { items: Array<{ filename: string }> }).items.map((i) => i.filename)).toEqual([
      '2026_1230_130000_0002F.MP4',
    ]);

    const summaryRes = await activeApp.inject({
      method: 'GET',
      url: '/api/queue/summary?search=nonexistent',
      headers: { cookie },
    });
    expect(summaryRes.statusCode).toBe(200);
    expect(summaryRes.json().active_item?.filename).toBe('2026_1230_140000_0001F.MP4');

    const daysRes = await activeApp.inject({ method: 'GET', url: '/api/queue/days', headers: { cookie } });
    expect(daysRes.statusCode).toBe(200);
    expect(daysRes.json().days[0]).toMatchObject({ day: '2026-12-30', held: 1, downloading: 1, failed: 1, pending: 1 });

    const dayRes = await activeApp.inject({
      method: 'GET',
      url: '/api/queue/day/2026-12-30?state=failed',
      headers: { cookie },
    });
    expect(dayRes.statusCode).toBe(200);
    expect((dayRes.json() as { items: Array<{ filename: string }> }).items.map((i) => i.filename)).toEqual([
      '2026_1230_120000_0003F.MP4',
    ]);
  });

  it('supports unverified camera deletes with explicit flag, enforces protection/size guards, and short-circuits unreachable camera', async () => {
    const http = await import('node:http');
    const deleteCalls: string[] = [];
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'content-length': '999' });
        res.end();
        return;
      }
      if (u.searchParams.get('cmd') === '4003') {
        deleteCalls.push(req.url ?? '');
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end('<Function><Cmd>4003</Cmd><Status>0</Status></Function>');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const port = (srv.address() as { port: number }).port;
    const addr = `127.0.0.1:${port}`;

    try {
      const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'viofosync-qdel-cfg-'));
      const recDir = fs.mkdtempSync(path.join(os.tmpdir(), 'viofosync-qdel-rec-'));
      tmpDirs.push(cfgDir, recDir);
      process.env.CONFIG_DIR = cfgDir;
      process.env.RECORDINGS = recDir;
      process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

      activeApp = await createApp();
      await activeApp.init();
      await activeApp.getHttpAdapter().getInstance().ready();

      const setupRes = await activeApp.inject({
        method: 'POST',
        url: '/setup',
        payload: {
          address: addr,
          password: 'queue-delete-password-123',
          confirm: 'queue-delete-password-123',
          scope: 'everything',
        },
      });
      expect(setupRes.statusCode).toBe(201);
      const cookie = extractCookie(setupRes.headers['set-cookie']);
      const meRes = await activeApp.inject({ method: 'GET', url: '/api/auth/csrf', headers: { cookie } });
      const csrf = (meRes.json() as { csrf: string }).csrf;
      const headers = { cookie, 'x-csrf-token': csrf };

      const db = activeApp.get(DbService);
      const hub = activeApp.get(HubService);
      const queue = activeApp.get(QueueService);
      hub.recordSdUsage(addr, 5000, 5);
      const now = Math.floor(Date.now() / 1000);
      const localDonePath = queue.destPathFor('2026_1230_140000_0004F.MP4', now, false);
      fs.mkdirSync(path.dirname(localDonePath), { recursive: true });
      fs.writeFileSync(localDonePath, Buffer.alloc(100, 0x01));

      const ins = db.sqlite.prepare(
        `INSERT INTO download_queue
          (filename, source_dir, remote_size, recorded_at, camera, event_type, state, locked, enqueued_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      ins.run('2026_1230_140000_0001F.MP4', '/DCIM/Movie/2026_1230_140000_0001F.MP4', 1000, now, 'F', 'normal', 'pending', 0, now);
      ins.run('2026_1230_140000_0002F.MP4', '/DCIM/Movie/RO/2026_1230_140000_0002F.MP4', 1000, now, 'F', 'event', 'pending', 0, now);
      ins.run('2026_1230_140000_0003F.MP4', '/DCIM/Movie/2026_1230_140000_0003F.MP4', 1000, now, 'F', 'normal', 'pending', 1, now);
      ins.run('2026_1230_140000_0004F.MP4', '/DCIM/Movie/2026_1230_140000_0004F.MP4', 100, now, 'F', 'normal', 'done', 0, now);
      ins.run('2026_1230_140000_0005F.MP4', '/DCIM/Movie/2026_1230_140000_0005F.MP4', 1000, now, 'F', 'normal', 'gone', 0, now);

      // 1. Without allow_unverified, pending clip is refused with not_downloaded and 0 cmd=4003 calls
      const r1 = await activeApp.inject({
        method: 'POST',
        url: '/api/queue/delete-camera',
        headers,
        payload: { filenames: ['2026_1230_140000_0001F.MP4'] },
      });
      expect(r1.statusCode).toBe(201);
      expect(r1.json()).toMatchObject({
        deleted: 0,
        refused: [{ filename: '2026_1230_140000_0001F.MP4', code: 'not_downloaded' }],
      });
      expect(deleteCalls.length).toBe(0);

      // 2. With allow_unverified=true (force=false): 0001 deleted, RO/locked/gone/size_mismatch refused
      const r2 = await activeApp.inject({
        method: 'POST',
        url: '/api/queue/delete-camera',
        headers,
        payload: {
          filenames: [
            '2026_1230_140000_0001F.MP4',
            '2026_1230_140000_0002F.MP4',
            '2026_1230_140000_0003F.MP4',
            '2026_1230_140000_0004F.MP4',
            '2026_1230_140000_0005F.MP4',
          ],
          allow_unverified: true,
        },
      });
      expect(r2.statusCode).toBe(201);
      const b2 = r2.json() as {
        deleted: number;
        deleted_verified: number;
        deleted_unverified: number;
        refused: Array<{ filename: string; code: string }>;
      };
      expect(b2.deleted).toBe(1);
      expect(b2.deleted_verified).toBe(0);
      expect(b2.deleted_unverified).toBe(1);
      expect(b2.refused.map((r) => [r.filename, r.code]).sort()).toEqual([
        ['2026_1230_140000_0002F.MP4', 'ro_protected'],
        ['2026_1230_140000_0003F.MP4', 'locked'],
        ['2026_1230_140000_0004F.MP4', 'size_mismatch'],
        ['2026_1230_140000_0005F.MP4', 'already_gone'],
      ]);
      expect(deleteCalls).toEqual(['/?custom=1&cmd=4003&str=A:%5CDCIM%5CMovie%5C2026_1230_140000_0001F.MP4']);
      expect(hub.getSdUsage(addr)?.usedBytes).toBe(4000);
      const row1 = db.sqlite
        .prepare("SELECT state, skip_reason FROM download_queue WHERE filename = '2026_1230_140000_0001F.MP4'")
        .get() as { state: string; skip_reason: string };
      expect(row1).toEqual({ state: 'gone', skip_reason: 'deleted_unverified' });

      // downloadNext must never resurrect gone clips
      expect(queue.downloadNext(['2026_1230_140000_0001F.MP4'])).toBe(0);

      // 3. With allow_unverified=true and force=true: RO and locked succeed
      const r3 = await activeApp.inject({
        method: 'POST',
        url: '/api/queue/delete-camera',
        headers,
        payload: {
          filenames: ['2026_1230_140000_0002F.MP4', '2026_1230_140000_0003F.MP4'],
          allow_unverified: true,
          force: true,
        },
      });
      expect(r3.json()).toMatchObject({ deleted: 2, deleted_unverified: 2, refused: [] });
      expect(hub.getSdUsage(addr)?.usedBytes).toBe(2000);

      // 4. Unreachable camera short-circuits after first failure
      await activeApp.get(SettingsService).update({ ADDRESS: '127.0.0.1:1', ADDRESS_FALLBACK: '' });
      db.sqlite
        .prepare("UPDATE download_queue SET state = 'pending' WHERE filename IN ('2026_1230_140000_0002F.MP4', '2026_1230_140000_0003F.MP4')")
        .run();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      const r4 = await activeApp.inject({
        method: 'POST',
        url: '/api/queue/delete-camera',
        headers,
        payload: {
          filenames: ['2026_1230_140000_0002F.MP4', '2026_1230_140000_0003F.MP4'],
          allow_unverified: true,
          force: true,
        },
      });
      expect(r4.json()).toMatchObject({
        deleted: 0,
        refused: [
          { filename: '2026_1230_140000_0002F.MP4', code: 'camera_unreachable' },
          { filename: '2026_1230_140000_0003F.MP4', code: 'camera_unreachable' },
        ],
      });
    } finally {
      if (srv.listening) await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
