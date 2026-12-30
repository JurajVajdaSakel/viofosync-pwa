import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedLocalSandbox } from './lib/local-seed.mjs';
import { startMockNovatekServer } from './lib/mock-novatek.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function getFreePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
    });
  });
}

function httpReq(port, urlPath, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, ...opts }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(`[local-smoke] FAIL: ${msg}`);
}

async function waitForReady(port, getStderr) {
  for (let i = 0; i < 40; i++) {
    try {
      await httpReq(port, '/api/setup/status');
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error(`[local-smoke] Server failed to start. stderr=${getStderr()}`);
}

async function runChecks(port, configDir) {
  assert(fs.existsSync(path.join(configDir, 'viofosync.db.v2.bak')), 'expected viofosync.db.v2.bak');

  const rRoot = await httpReq(port, '/');
  assert(rRoot.status === 200, `GET / returned ${rRoot.status}`);
  assert(String(rRoot.headers['cache-control'] ?? '').includes('no-cache, no-store, must-revalidate'), 'missing no-cache headers');

  const rWorker = await httpReq(port, '/maplibre-gl-worker.mjs');
  assert(rWorker.status === 200, `GET /maplibre-gl-worker.mjs returned ${rWorker.status}`);
  assert(String(rWorker.headers['content-type'] ?? '').includes('javascript'), `unexpected worker content-type: ${rWorker.headers['content-type']}`);

  const loginBody = JSON.stringify({ password: 'smoke-password' });
  const rLogin = await httpReq(port, '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(loginBody)) },
    body: loginBody,
  });
  assert(rLogin.status === 200 || rLogin.status === 201, `login returned ${rLogin.status}`);
  const csrf = JSON.parse(rLogin.body).csrf;
  const setCookie = rLogin.headers['set-cookie'];
  const cookie = Array.isArray(setCookie) ? setCookie[0].split(';')[0] : String(setCookie ?? '').split(';')[0];

  const rCam = await httpReq(port, '/api/camera/info', { headers: { cookie } });
  assert(rCam.status === 200, `GET /api/camera/info returned ${rCam.status}`);
  const cam = JSON.parse(rCam.body);
  assert(cam.model === 'A329S', `expected mock model A329S, got ${cam.model}`);
  assert(cam.camera_tag === 'F+R+T', `expected mock camera_tag F+R+T, got ${cam.camera_tag}`);

  const rOv = await httpReq(port, '/api/camera/overview', { headers: { cookie } });
  assert(rOv.status === 200, `GET /api/camera/overview returned ${rOv.status}`);
  const ov = JSON.parse(rOv.body);
  assert(ov.info.voltage_v === 12.6, `expected mock voltage_v 12.6, got ${ov.info.voltage_v}`);
  assert(ov.info.acc_connected === true, `expected mock acc_connected true, got ${ov.info.acc_connected}`);
  assert(ov.info.ssd_free_space_bytes === 256000000000, `unexpected mock ssd_free_space_bytes ${ov.info.ssd_free_space_bytes}`);
  assert(ov.hdr_schedule?.supported === true, 'expected mock hdr_schedule.supported true');
  assert(ov.watermarks?.supported === true, 'expected mock watermarks.supported true');

  const rVf = await httpReq(port, '/api/camera/viewfinder/status', { headers: { cookie } });
  assert(rVf.status === 200, `GET /api/camera/viewfinder/status returned ${rVf.status}`);
  const vf = JSON.parse(rVf.body);
  assert(vf.discovered === true && vf.rtsp_path === 'xxxx.mov', `unexpected viewfinder status: ${rVf.body}`);

  const postHeaders = { cookie, 'x-csrf-token': csrf, 'Content-Type': 'application/json', 'Content-Length': '2' };
  const rClk = await httpReq(port, '/api/camera/clock/sync', { method: 'POST', headers: postHeaders, body: '{}' });
  assert(rClk.status === 200 || rClk.status === 201, `POST /api/camera/clock/sync returned ${rClk.status}`);
  assert(JSON.parse(rClk.body).ok === true, 'expected clock sync ok=true');

  const rSnap = await httpReq(port, '/api/camera/snapshot', { method: 'POST', headers: postHeaders, body: '{}' });
  assert(rSnap.status === 200 || rSnap.status === 201, `POST /api/camera/snapshot returned ${rSnap.status}`);
  assert(JSON.parse(rSnap.body).ok === true, 'expected snapshot ok=true');

  const rShareSpa = await httpReq(port, '/s/nonexistent');
  assert(rShareSpa.status === 200 && String(rShareSpa.headers['content-type'] ?? '').includes('text/html'), 'bad /s/:token SPA response');

  const rShareApi = await httpReq(port, '/api/shares/public/nonexistent');
  assert(rShareApi.status === 404 && String(rShareApi.headers['content-type'] ?? '').includes('application/json'), 'bad /api/shares/public/:token response');

  const rDash = await httpReq(port, '/api/dashboard', { headers: { cookie } });
  assert(rDash.status === 200, `GET /api/dashboard returned ${rDash.status}`);
  const dash = JSON.parse(rDash.body);
  for (const key of ['archive', 'storage', 'queue', 'recent_journeys', 'logs']) {
    assert(key in dash, `GET /api/dashboard missing required key "${key}"`);
  }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'viofosync-smoke-'));
  const mock = await startMockNovatekServer({ port: 0, sdDir: path.join(tmpDir, 'camera-sd') });
  let child;
  try {
    const seeded = seedLocalSandbox({ baseDir: tmpDir, mockCameraPort: mock.port, password: 'smoke-password' });
    const apiRequire = createRequire(new URL('../apps/api/package.json', import.meta.url));
    const Database = apiRequire('better-sqlite3');
    const db = new Database(path.join(seeded.configDir, 'viofosync.db'));
    db.exec('CREATE TABLE clip_index (id INTEGER PRIMARY KEY, path TEXT UNIQUE, basename TEXT, group_name TEXT, timestamp INTEGER, camera TEXT, sequence TEXT, event_type TEXT, duration_s REAL, size_bytes INTEGER, has_gpx INTEGER DEFAULT 0, gps_examined INTEGER DEFAULT 0, scanned_at INTEGER);');
    db.close();

    const port = await getFreePort();
    let stderr = '';
    child = spawn(process.execPath, [path.join(root, 'apps/api/dist/main.js')], {
      env: {
        ...process.env,
        WEB_HOST: '127.0.0.1',
        WEB_PORT: String(port),
        CONFIG_DIR: seeded.configDir,
        RECORDINGS: seeded.recordingsDir,
        WEB_DIST_DIR: path.join(root, 'apps/web/dist/web/browser'),
        VIOFOSYNC_DISABLE_WORKERS: '1',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    child.stderr.on('data', (d) => (stderr += String(d)));

    await waitForReady(port, () => stderr);
    await runChecks(port, seeded.configDir);
    console.log(`[local-smoke] OK — v2→v3 backup, auth, SPA /s/:token, and live Mock Novatek A329S (F+R+T) verified.`);
  } finally {
    if (child && !child.killed) {
      child.kill('SIGTERM');
      await new Promise((r) => {
        child.once('exit', r);
        setTimeout(r, 2000);
      });
    }
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

await main();
