import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachShutdownHandlers, ensureSandboxDirs, seedLocalSandbox } from './lib/local-seed.mjs';
import { startMockNovatekServer } from './lib/mock-novatek.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseFlags(argv) {
  const out = {
    seed: false,
    mockCamera: false,
    reset: false,
    build: false,
    noAuth: false,
    port: 8080,
    mockPort: 9191,
    dir: path.join(root, '.local-dev'),
  };
  for (const arg of argv) {
    if (arg === '--seed') out.seed = true;
    else if (arg === '--mock-camera') out.mockCamera = true;
    else if (arg === '--reset') out.reset = true;
    else if (arg === '--build') out.build = true;
    else if (arg === '--no-auth') out.noAuth = true;
    else if (arg.startsWith('--port=')) out.port = Number(arg.slice(7));
    else if (arg.startsWith('--mock-port=')) out.mockPort = Number(arg.slice(12));
    else if (arg.startsWith('--dir=')) out.dir = path.resolve(arg.slice(6));
  }
  return out;
}

function ensureBuilt(forceBuild) {
  const apiEntry = path.join(root, 'apps/api/dist/main.js');
  const webIndex = path.join(root, 'apps/web/dist/web/browser/index.html');
  if (!forceBuild && fs.existsSync(apiEntry) && fs.existsSync(webIndex)) return;
  console.log('[local] Building monorepo...');
  const res = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

async function main() {
  const opts = parseFlags(process.argv.slice(2));
  if (opts.reset && fs.existsSync(opts.dir)) {
    fs.rmSync(opts.dir, { recursive: true, force: true });
    console.log(`[local] Reset sandbox: ${opts.dir}`);
  }
  const { configDir, recordingsDir, sdDir } = ensureSandboxDirs(opts.dir);

  ensureBuilt(opts.build);

  if (opts.seed) {
    const info = seedLocalSandbox({ baseDir: opts.dir, mockCameraPort: opts.mockPort, noAuth: opts.noAuth });
    console.log(`[local] Seeded ${info.createdClips} clip(s), config=${info.wroteConfig ? 'created' : 'kept'}`);
  }

  const mock = opts.mockCamera
    ? await startMockNovatekServer({ port: opts.mockPort, sdDir })
    : null;

  console.log('------------------------------------------------------------');
  console.log(`ViofoSync v3 Local App : http://127.0.0.1:${opts.port}`);
  console.log(`Sandbox Directory      : ${opts.dir}`);
  console.log(`Login                  : ${opts.noAuth ? 'disabled (--no-auth)' : opts.seed ? 'password "viofosync"' : 'run /setup wizard or existing config.json'}`);
  if (mock) console.log(`Mock Viofo A329S API   : ${mock.url} (SD: ${sdDir})`);
  console.log('------------------------------------------------------------');

  const api = spawn(process.execPath, [path.join(root, 'apps/api/dist/main.js')], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      CONFIG_DIR: configDir,
      RECORDINGS: recordingsDir,
      WEB_HOST: '127.0.0.1',
      WEB_PORT: String(opts.port),
      WEB_DIST_DIR: path.join(root, 'apps/web/dist/web/browser'),
    },
  });

  attachShutdownHandlers([api], mock);
  api.once('exit', async (code) => {
    if (mock) await mock.close();
    process.exit(code ?? 0);
  });
}

await main();
