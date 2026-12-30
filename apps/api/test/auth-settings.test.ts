import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MASKED_SECRET } from '@viofosync/shared';
import { createApp } from '../src/main.js';

const tmpDirs: string[] = [];
let activeApp: NestFastifyApplication | null = null;

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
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

function extractCookie(setCookie: string | string[] | undefined): string {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of arr) {
    if (c.startsWith('viofosync_session=')) return c.split(';')[0];
  }
  return '';
}

describe('auth, setup, CSRF, secret rotation & debug bundle redaction', () => {
  it('supports first-run setup, bcrypt login, CSRF enforcement, rate limiting, secret rotation, and secret redaction', async () => {
    const configDir = makeTmpDir('viofosync-auth-cfg-');
    const recDir = makeTmpDir('viofosync-auth-rec-');
    process.env.CONFIG_DIR = configDir;
    process.env.RECORDINGS = recDir;
    process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

    activeApp = await createApp();
    await activeApp.init();
    await activeApp.getHttpAdapter().getInstance().ready();

    // 1. Initially unconfigured
    const statusRes = await activeApp.inject({ method: 'GET', url: '/api/setup/status' });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().unconfigured).toBe(true);

    // 2. Complete setup wizard
    const setupRes = await activeApp.inject({
      method: 'POST',
      url: '/setup',
      payload: {
        address: '192.168.10.20',
        password: 'super-strong-password',
        confirm: 'super-strong-password',
        scope: 'everything',
        home_lat: '43.65',
        home_lon: '-79.38',
      },
    });
    expect(setupRes.statusCode).toBe(201);
    const cookie1 = extractCookie(setupRes.headers['set-cookie']);
    const csrf1 = setupRes.json().csrf as string;
    expect(cookie1).toContain('viofosync_session=');
    expect(csrf1.length).toBeGreaterThan(10);

    // 3. Unauthenticated request blocked
    expect((await activeApp.inject({ method: 'GET', url: '/api/settings' })).statusCode).toBe(401);

    // 4. Missing CSRF blocked on mutation
    const noCsrf = await activeApp.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: cookie1 },
      payload: { THEME: 'light' },
    });
    expect(noCsrf.statusCode).toBe(403);

    // 5. Valid CSRF updates settings & preserves MASKED_SECRET
    const putOk = await activeApp.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: cookie1, 'x-csrf-token': csrf1 },
      payload: {
        MQTT_ENABLED: true,
        MQTT_HOST: '10.0.0.5',
        MQTT_PASSWORD: 'mqtt-secret-value',
        WEBHOOK_URL: 'https://discord.com/api/webhooks/12345/super-secret-hook',
        NOMINATIM_EMAIL: 'user@example.com',
      },
    });
    expect(putOk.statusCode).toBe(200);
    expect(putOk.json().editable.MQTT_PASSWORD).toBe(MASKED_SECRET);
    expect(putOk.json().editable.WEBHOOK_URL).toBe(MASKED_SECRET);

    // Round-trip MASKED_SECRET without overwriting stored secrets
    const putMasked = await activeApp.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: cookie1, 'x-csrf-token': csrf1 },
      payload: { MQTT_PASSWORD: MASKED_SECRET, WEBHOOK_URL: MASKED_SECRET, THEME: 'light' },
    });
    expect(putMasked.statusCode).toBe(200);
    const diskConfig = JSON.parse(fs.readFileSync(path.join(configDir, 'config.json'), 'utf8'));
    expect(diskConfig.MQTT_PASSWORD).toBe('mqtt-secret-value');
    expect(diskConfig.WEBHOOK_URL).toBe('https://discord.com/api/webhooks/12345/super-secret-hook');

    // Malformed percent-encoded cookie must NOT throw 500
    const badCookieRes = await activeApp.inject({
      method: 'GET',
      url: '/api/setup/status',
      headers: { cookie: 'bad=%ZZ; other=1' },
    });
    expect(badCookieRes.statusCode).toBe(200);

    // Secondary vehicle address must be redacted from debug bundle
    const addCamRes = await activeApp.inject({
      method: 'POST',
      url: '/api/cameras',
      headers: { cookie: cookie1, 'x-csrf-token': csrf1 },
      payload: { name: 'Second Car', address_primary: '10.99.88.77' },
    });
    expect(addCamRes.statusCode).toBe(201);
    const db = (await import('../src/db/db.service.js')).DbService;
    const dbInst = activeApp.get(db);
    dbInst.sqlite
      .prepare('INSERT INTO app_log (ts, levelno, level, logger, message) VALUES (?, ?, ?, ?, ?)')
      .run(Date.now() / 1000, 30, 'WARNING', 'sync', 'Secondary camera 10.99.88.77 unreachable');

    // 6. Debug bundle strictly redacts secrets, addresses, email, and locations
    const bundleRes = await activeApp.inject({
      method: 'GET',
      url: '/api/debug-bundle',
      headers: { cookie: cookie1 },
    });
    expect(bundleRes.statusCode).toBe(200);
    const md = bundleRes.body;
    expect(md).not.toContain('mqtt-secret-value');
    expect(md).not.toContain('super-secret-hook');
    expect(md).not.toContain('user@example.com');
    expect(md).not.toContain('192.168.10.20');
    expect(md).not.toContain('10.0.0.5');
    expect(md).not.toContain('10.99.88.77');
    expect(md).not.toContain('43.65');
    expect(md).toContain('redacted');

    // 6b. Logout requires CSRF
    const logoutNoCsrf = await activeApp.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: cookie1 },
    });
    expect(logoutNoCsrf.statusCode).toBe(403);

    // 6c. Change password with logout_others returns fresh cookie + CSRF
    const pwRes = await activeApp.inject({
      method: 'POST',
      url: '/api/settings/password',
      headers: { cookie: cookie1, 'x-csrf-token': csrf1 },
      payload: { current: 'super-strong-password', new_password: 'new-strong-password', logout_others: true },
    });
    expect(pwRes.statusCode).toBe(201);
    const cookie2 = extractCookie(pwRes.headers['set-cookie']);
    const csrf2 = pwRes.json().csrf as string;
    expect(csrf2.length).toBeGreaterThan(10);
    expect((await activeApp.inject({ method: 'GET', url: '/api/settings', headers: { cookie: cookie1 } })).statusCode).toBe(401);
    const logoutOk = await activeApp.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: cookie2, 'x-csrf-token': csrf2 },
    });
    expect(logoutOk.statusCode).toBe(200);

    // 7. Re-login and rotate session secret -> existing cookie IMMEDIATELY returns 401
    const relogin = await activeApp.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'new-strong-password' },
    });
    const cookie3 = extractCookie(relogin.headers['set-cookie']);
    const csrf3 = relogin.json().csrf as string;
    const rotateRes = await activeApp.inject({
      method: 'POST',
      url: '/api/settings/rotate-secret',
      headers: { cookie: cookie3, 'x-csrf-token': csrf3 },
    });
    expect(rotateRes.statusCode).toBe(201);
    const afterRotate = await activeApp.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { cookie: cookie3 },
    });
    expect(afterRotate.statusCode).toBe(401);

    // 8. Rate limiter triggers 429 on 6th bad login attempt
    for (let i = 0; i < 5; i++) {
      const r = await activeApp.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: 'wrong' },
      });
      expect(r.statusCode).toBe(401);
    }
    const r6 = await activeApp.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'wrong' },
    });
    expect(r6.statusCode).toBe(429);
  });

  it('authenticates against a Python-style $2b$ bcrypt hash', async () => {
    const configDir = makeTmpDir('viofosync-b2b-cfg-');
    const recDir = makeTmpDir('viofosync-b2b-rec-');
    const hash = bcrypt.hashSync('legacy-v2-pass', 4).replace(/^\$2[ay]\$/, '$2b$');
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ WEB_PASSWORD_HASH: hash }));
    process.env.CONFIG_DIR = configDir;
    process.env.RECORDINGS = recDir;
    process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

    activeApp = await createApp();
    await activeApp.init();
    await activeApp.getHttpAdapter().getInstance().ready();

    const loginRes = await activeApp.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'legacy-v2-pass' },
    });
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.json().ok).toBe(true);
  });
});
