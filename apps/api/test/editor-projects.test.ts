import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createDefaultProjectAst } from '@viofosync/shared';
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

afterEach(async () => {
  if (activeApp) {
    await activeApp.close();
    activeApp = null;
  }
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('editor_projects CRUD API', () => {
  it('enforces session + CSRF, validates Zod payload, and supports full create/list/get/update/delete', async () => {
    process.env.CONFIG_DIR = makeTmpDir('viofosync-editor-cfg-');
    process.env.RECORDINGS = makeTmpDir('viofosync-editor-rec-');
    process.env.VIOFOSYNC_DISABLE_WORKERS = '1';

    activeApp = await createApp();
    await activeApp.init();
    await activeApp.getHttpAdapter().getInstance().ready();

    // Setup authenticated session
    const setupRes = await activeApp.inject({
      method: 'POST',
      url: '/setup',
      payload: {
        address: '192.168.10.20',
        password: 'editor-password-123',
        confirm: 'editor-password-123',
        scope: 'everything',
      },
    });
    expect(setupRes.statusCode).toBe(201);
    const cookie = extractCookie(setupRes.headers['set-cookie']);
    const csrf = setupRes.json().csrf as string;

    // 401 when unauthenticated
    expect((await activeApp.inject({ method: 'GET', url: '/api/editor/projects' })).statusCode).toBe(401);

    const ast = createDefaultProjectAst(1000, 1060, 'front', 'rear');

    // 403 when CSRF missing on POST
    const noCsrf = await activeApp.inject({
      method: 'POST',
      url: '/api/editor/projects',
      headers: { cookie },
      payload: { title: 'Test', in_ts: 1000, out_ts: 1060, project: ast },
    });
    expect(noCsrf.statusCode).toBe(403);

    // 400 on invalid Zod payload (out_ts <= in_ts)
    const badRes = await activeApp.inject({
      method: 'POST',
      url: '/api/editor/projects',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { title: 'Invalid', in_ts: 1060, out_ts: 1000, project: ast },
    });
    expect(badRes.statusCode).toBe(400);

    // Create
    const createRes = await activeApp.inject({
      method: 'POST',
      url: '/api/editor/projects',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: {
        title: '  Highway Merge  ',
        date: '2026-03-15',
        journey_idx: 1,
        in_ts: 1000,
        out_ts: 1060,
        project: ast,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.title).toBe('Highway Merge');
    expect(created.date).toBe('2026-03-15');
    expect(created.project.version).toBe(1);

    // List (filtered & unfiltered)
    const listRes = await activeApp.inject({
      method: 'GET',
      url: '/api/editor/projects?date=2026-03-15',
      headers: { cookie },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().projects).toHaveLength(1);

    const otherDay = await activeApp.inject({
      method: 'GET',
      url: '/api/editor/projects?date=2026-03-16',
      headers: { cookie },
    });
    expect(otherDay.json().projects).toHaveLength(0);

    // Get
    const getRes = await activeApp.inject({
      method: 'GET',
      url: `/api/editor/projects/${created.id}`,
      headers: { cookie },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().id).toBe(created.id);

    // Update (partial merge preserves date & journey_idx)
    const updateRes = await activeApp.inject({
      method: 'PUT',
      url: `/api/editor/projects/${created.id}`,
      headers: { cookie, 'x-csrf-token': csrf },
      payload: {
        title: 'Highway Merge (Final)',
        project: { ...ast, defaultPreset: 'social_25mb' },
      },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.json().title).toBe('Highway Merge (Final)');
    expect(updateRes.json().date).toBe('2026-03-15');
    expect(updateRes.json().project.defaultPreset).toBe('social_25mb');

    // Delete
    const delRes = await activeApp.inject({
      method: 'DELETE',
      url: `/api/editor/projects/${created.id}`,
      headers: { cookie, 'x-csrf-token': csrf },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().deleted).toBe(true);

    const missingRes = await activeApp.inject({
      method: 'GET',
      url: `/api/editor/projects/${created.id}`,
      headers: { cookie },
    });
    expect(missingRes.statusCode).toBe(404);
  });
});
