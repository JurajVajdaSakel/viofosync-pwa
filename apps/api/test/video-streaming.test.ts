import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ArchiveService } from '../src/archive/archive.service.js';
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

describe('Fastify native 206 byte-range video streaming', () => {
  it('supports 200 attachment download, ?inline=1 playback, 206 partial ranges, and 416 errors', async () => {
    const configDir = makeTmpDir('viofosync-vid-cfg-');
    const recDir = makeTmpDir('viofosync-vid-rec-');
    const hash = bcrypt.hashSync('test-pass-1234', 4);
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ WEB_PASSWORD_HASH: hash }));

    const dayDir = path.join(recDir, '2026-03-15');
    fs.mkdirSync(dayDir, { recursive: true });
    const clipPath = path.join(dayDir, '2026_0315_120000_0001F.MP4');
    const payload = Buffer.alloc(2048);
    for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
    fs.writeFileSync(clipPath, payload);

    process.env.CONFIG_DIR = configDir;
    process.env.RECORDINGS = recDir;
    process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

    activeApp = await createApp();
    await activeApp.init();
    await activeApp.getHttpAdapter().getInstance().ready();

    const archive = activeApp.get(ArchiveService);
    const scanRes = archive.scan();
    expect(scanRes.indexed).toBe(1);

    const login = await activeApp.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'test-pass-1234' },
    });
    const cookie = String(login.headers['set-cookie']).split(';')[0];

    // Full download -> 200 attachment
    const full = await activeApp.inject({
      method: 'GET',
      url: '/api/archive/clip/1/video',
      headers: { cookie },
    });
    expect(full.statusCode).toBe(200);
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(String(full.headers['content-disposition'])).toContain('attachment');
    expect(full.rawPayload.length).toBe(2048);

    // Inline playback -> ?inline=1
    const inline = await activeApp.inject({
      method: 'GET',
      url: '/api/archive/clip/1/video?inline=1',
      headers: { cookie },
    });
    expect(inline.statusCode).toBe(200);
    expect(String(inline.headers['content-disposition'])).toContain('inline');
    expect(String(inline.headers['content-disposition'])).not.toContain('attachment');

    // Byte range -> 206 Partial Content
    const partial = await activeApp.inject({
      method: 'GET',
      url: '/api/archive/clip/1/video?inline=1',
      headers: { cookie, range: 'bytes=100-199' },
    });
    expect(partial.statusCode).toBe(206);
    expect(partial.headers['content-range']).toBe('bytes 100-199/2048');
    expect(partial.rawPayload.equals(payload.subarray(100, 200))).toBe(true);

    // Open-ended range
    const tail = await activeApp.inject({
      method: 'GET',
      url: '/api/archive/clip/1/video?inline=1',
      headers: { cookie, range: 'bytes=2000-' },
    });
    expect(tail.statusCode).toBe(206);
    expect(tail.headers['content-range']).toBe('bytes 2000-2047/2048');
    expect(tail.rawPayload.length).toBe(48);

    // Invalid range -> 416
    const bad = await activeApp.inject({
      method: 'GET',
      url: '/api/archive/clip/1/video?inline=1',
      headers: { cookie, range: 'bytes=9999-10000' },
    });
    expect(bad.statusCode).toBe(416);
    expect(bad.headers['content-range']).toBe('bytes */2048');

    // Binary MP4 browser upload via POST /api/import/upload with video/mp4
    const csrfRes = await activeApp.inject({
      method: 'GET',
      url: '/api/auth/csrf',
      headers: { cookie },
    });
    const csrf = csrfRes.json().csrf as string;
    const uploadBytes = Buffer.alloc(512, 0xab);
    const uploadRes = await activeApp.inject({
      method: 'POST',
      url: '/api/import/upload',
      headers: {
        cookie,
        'x-csrf-token': csrf,
        'content-type': 'video/mp4',
        'x-import-path': '2026_0315_120100_0002F.MP4',
        'x-import-size': String(uploadBytes.length),
      },
      payload: uploadBytes,
    });
    expect(uploadRes.statusCode).toBe(201);
    expect(uploadRes.json()).toMatchObject({
      status: 'imported',
      filename: '2026_0315_120100_0002F.MP4',
      size_bytes: 512,
    });
  });
});
