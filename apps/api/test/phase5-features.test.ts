import 'reflect-metadata';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DbService } from '../src/db/db.service.js';
import { ExportsService } from '../src/exports/exports.service.js';
import { createApp } from '../src/main.js';
import { encryptWebPushPayload, generateVapidKeys } from '../src/notify/vapid-push.js';
import { formatWebhookRequest } from '../src/notify/webhook-formatter.js';

const tmpDirs: string[] = [];
let activeApp: NestFastifyApplication | null = null;
let webhookServer: http.Server | null = null;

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

afterEach(async () => {
  if (activeApp) {
    await activeApp.close();
    activeApp = null;
  }
  if (webhookServer) {
    await new Promise<void>((resolve) => webhookServer!.close(() => resolve()));
    webhookServer = null;
  }
  delete process.env.CONFIG_DIR;
  delete process.env.RECORDINGS;
  delete process.env.VIOFOSYNC_DISABLE_WORKERS;
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('Phase 5: vehicles, viewfinder, expiring shares, Web Push & webhooks', () => {
  it('supports RFC 8291 Web Push round-trip decrypt and webhook formatters', () => {
    const vapid = generateVapidKeys();
    expect(vapid.publicKeyB64.length).toBeGreaterThan(80);

    const ua = crypto.createECDH('prime256v1');
    ua.generateKeys();
    const authSecret = crypto.randomBytes(16);
    const sub = {
      endpoint: 'https://push.example/sub/1',
      p256dh: ua.getPublicKey().toString('base64url'),
      auth: authSecret.toString('base64url'),
    };
    const msg = Buffer.from(JSON.stringify({ title: 'Impact', body: 'RO clip synced' }));
    const enc = encryptWebPushPayload(sub, msg);

    // Decrypt using receiver UA private key to verify strict RFC 8291 correctness
    const salt = enc.body.subarray(0, 16);
    const idlen = enc.body.readUInt8(20);
    const asPub = enc.body.subarray(21, 21 + idlen);
    const ct = enc.body.subarray(21 + idlen);
    const tag = ct.subarray(ct.length - 16);
    const ciphertext = ct.subarray(0, ct.length - 16);
    const shared = ua.computeSecret(asPub);
    const ikmInfo = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, ikmInfo, 32));
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    expect(plain[plain.length - 1]).toBe(0x02);
    expect(plain.subarray(0, plain.length - 1).toString('utf8')).toBe(msg.toString('utf8'));

    const discord = formatWebhookRequest('https://discord.com/api/webhooks/123/abc', {
      event: 'export_done', title: 'Ready', message: 'Clip done', instance: 'Viofo', timestamp: 1,
    });
    expect(JSON.parse(discord!.body)).toMatchObject({ username: 'Viofo', content: '**Ready**\nClip done' });

    const ntfy = formatWebhookRequest('https://ntfy.sh/viofosync-alerts', {
      event: 'ro_synced', title: 'RO Event', message: 'Impact clip saved', instance: 'Civic', timestamp: 1,
    });
    expect(ntfy!.headers['Content-Type']).toBe('text/plain; charset=utf-8');
    expect(ntfy!.headers.Title).toBe('RO Event');
    expect(ntfy!.body).toBe('[Civic] Impact clip saved');

    expect(formatWebhookRequest('file:///etc/passwd', {
      event: 'test', title: 'x', message: 'y', instance: 'z', timestamp: 1,
    })).toBeNull();
  });

  it('runs multi-vehicle CRUD, viewfinder validation, expiring share limits, and webhook delivery', async () => {
    const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
    webhookServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += String(c)));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        res.writeHead(200);
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => webhookServer!.listen(0, '127.0.0.1', resolve));
    const hookPort = (webhookServer.address() as { port: number }).port;

    const cfgDir = makeTmpDir('viofo-p5-cfg-');
    const recDir = makeTmpDir('viofo-p5-rec-');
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
        password: 'phase5-password-123',
        confirm: 'phase5-password-123',
        scope: 'everything',
      },
    });
    const cookie = extractCookie(setupRes.headers['set-cookie']);
    const csrf = setupRes.json().csrf as string;

    // 1. Multi-vehicle CRUD + activate syncs SettingsService + delete guards
    const list1 = await activeApp.inject({ method: 'GET', url: '/api/cameras', headers: { cookie } });
    expect(list1.json().cameras).toHaveLength(1);
    const defaultId = list1.json().cameras[0].id as number;
    expect((await activeApp.inject({ method: 'DELETE', url: `/api/cameras/${defaultId}`, headers: { cookie, 'x-csrf-token': csrf } })).statusCode).toBe(400);

    const createdCar = await activeApp.inject({
      method: 'POST',
      url: '/api/cameras',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { name: 'Civic Type R', plate: 'VTEC-99', color: '#ef4444', address_primary: '192.168.20.55' },
    });
    expect(createdCar.statusCode).toBe(201);
    const car2Id = createdCar.json().id as number;

    const actRes = await activeApp.inject({
      method: 'POST',
      url: `/api/cameras/${car2Id}/activate`,
      headers: { cookie, 'x-csrf-token': csrf },
    });
    expect(actRes.statusCode).toBe(201);
    expect(actRes.json().is_default).toBe(true);
    const settingsRes = await activeApp.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(settingsRes.json().editable.ADDRESS).toBe('192.168.20.55');

    // Updating an unrelated setting must NOT overwrite the active custom vehicle name
    await activeApp.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { RETENTION_MAX_DAYS: 14 },
    });
    const listAfterSave = await activeApp.inject({ method: 'GET', url: '/api/cameras', headers: { cookie } });
    const car2After = (listAfterSave.json().cameras as Array<{ id: number; name: string }>).find((c) => c.id === car2Id);
    expect(car2After?.name).toBe('Civic Type R');

    // Re-activate first car and delete second
    await activeApp.inject({ method: 'POST', url: `/api/cameras/${defaultId}/activate`, headers: { cookie, 'x-csrf-token': csrf } });
    const delCar = await activeApp.inject({ method: 'DELETE', url: `/api/cameras/${car2Id}`, headers: { cookie, 'x-csrf-token': csrf } });
    expect(delCar.json().deleted).toBe(true);

    // 2. Viewfinder status & SSRF/argument-injection path guard
    const vfOk = await activeApp.inject({ method: 'GET', url: '/api/camera/viewfinder/status?path=xxxx.mov', headers: { cookie } });
    expect(vfOk.statusCode).toBe(200);
    expect(vfOk.json().rtsp_path).toBe('xxxx.mov');
    const vfBad = await activeApp.inject({ method: 'GET', url: '/api/camera/viewfinder/status?path=../secret', headers: { cookie } });
    expect(vfBad.statusCode).toBe(400);

    // Viewfinder IPv6 wrapping and HTTP port stripping
    const { ViewfinderService } = await import('../src/novatek/viewfinder.service.js');
    const vfSvc = activeApp.get(ViewfinderService);
    const buildUrl = (vfSvc as unknown as { buildRtspUrlFor: (h: string, p: string) => string }).buildRtspUrlFor.bind(vfSvc);
    expect(buildUrl('::1', 'xxxx.mov')).toBe('rtsp://[::1]/xxxx.mov');
    expect(buildUrl('127.0.0.1:9191', 'xxxx.mov')).toBe('rtsp://127.0.0.1/xxxx.mov');

    // 3. Expiring Share Links (hash-only DB storage, inline 206 no-count, attachment max_downloads=1, revoke)
    const exportsSvc = activeApp.get(ExportsService);
    const db = activeApp.get(DbService);
    const dummyMp4 = path.join(exportsSvc.exportsDir(), 'export_share_test.mp4');
    fs.writeFileSync(dummyMp4, Buffer.alloc(1024, 0x41));
    const ins = db.sqlite
      .prepare("INSERT INTO export_jobs (type, clip_ids, state, progress, output_path, output_bytes, created_at, preset, title) VALUES ('pip', '[]', 'done', 1, ?, 1024, ?, 'mp4_h264', 'Share Demo')")
      .run(dummyMp4, Math.floor(Date.now() / 1000));
    const jobId = Number(ins.lastInsertRowid);

    const shareCreate = await activeApp.inject({
      method: 'POST',
      url: `/api/exports/${jobId}/share`,
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { ttl_hours: 24, max_downloads: 1 },
    });
    expect(shareCreate.statusCode).toBe(201);
    const { id: shareId, token } = shareCreate.json() as { id: number; token: string };
    const storedHash = (db.sqlite.prepare('SELECT token_hash FROM share_links WHERE id = ?').get(shareId) as { token_hash: string }).token_hash;
    expect(storedHash).toMatch(/^[a-f0-9]{64}$/);
    expect(storedHash).not.toBe(token);

    // Public unauthenticated metadata & inline 206 (must NOT increment downloads)
    const pubInfo = await activeApp.inject({ method: 'GET', url: `/api/shares/public/${token}` });
    expect(pubInfo.statusCode).toBe(200);
    expect(pubInfo.json().title).toBe('Share Demo');
    const inlineRes = await activeApp.inject({
      method: 'GET',
      url: `/api/shares/public/${token}/file?inline=1`,
      headers: { range: 'bytes=0-63' },
    });
    expect(inlineRes.statusCode).toBe(206);
    expect((await activeApp.inject({ method: 'GET', url: `/api/shares/public/${token}` })).json().downloads).toBe(0);

    // Attachment download increments to 1, second download hits 410 Gone
    expect((await activeApp.inject({ method: 'GET', url: `/api/shares/public/${token}/file` })).statusCode).toBe(200);
    expect((await activeApp.inject({ method: 'GET', url: `/api/shares/public/${token}/file` })).statusCode).toBe(410);

    // Revoke returns 404
    await activeApp.inject({ method: 'DELETE', url: `/api/shares/${shareId}`, headers: { cookie, 'x-csrf-token': csrf } });
    expect((await activeApp.inject({ method: 'GET', url: `/api/shares/public/${token}` })).statusCode).toBe(404);

    // Deleting an export job removes its share_links rows
    const shareCreate2 = await activeApp.inject({
      method: 'POST',
      url: `/api/exports/${jobId}/share`,
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { ttl_hours: 24 },
    });
    expect(shareCreate2.statusCode).toBe(201);
    await activeApp.inject({ method: 'DELETE', url: `/api/exports/${jobId}`, headers: { cookie, 'x-csrf-token': csrf } });
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM share_links WHERE export_job_id = ?').get(jobId)).toEqual({ n: 0 });

    // 4. Reject non-HTTP(S) Web Push endpoint and verify webhook test delivery
    const badSub = await activeApp.inject({
      method: 'POST',
      url: '/api/notify/push/subscribe',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { endpoint: 'javascript:alert(1)', keys: { p256dh: Buffer.alloc(65, 1).toString('base64url'), auth: Buffer.alloc(16, 2).toString('base64url') } },
    });
    expect(badSub.statusCode).toBe(400);

    await activeApp.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { WEBHOOK_URL: `http://127.0.0.1:${hookPort}/hook` },
    });
    const notifyRes = await activeApp.inject({
      method: 'POST',
      url: '/api/notify/test',
      headers: { cookie, 'x-csrf-token': csrf },
    });
    expect(notifyRes.statusCode).toBe(201);
    expect(notifyRes.json().webhook_sent).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0].headers['x-viofosync-event']).toBe('test');
  });
});
