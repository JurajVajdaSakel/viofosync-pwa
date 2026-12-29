import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachShutdownHandlers, ensureSandboxDirs, seedLocalSandbox } from './lib/local-seed.mjs';
import { startMockNovatekServer } from './lib/mock-novatek.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runBuildStep(workspace) {
  const res = spawnSync('npm', ['run', 'build', '-w', workspace], { cwd: root, stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const baseDir = path.join(root, '.local-dev');
  const { configDir, recordingsDir, sdDir } = ensureSandboxDirs(baseDir);

  runBuildStep('@viofosync/shared');
  runBuildStep('@viofosync/api');

  const shouldSeed = args.has('--seed') || !fs.existsSync(path.join(configDir, 'config.json'));
  if (shouldSeed) seedLocalSandbox({ baseDir, mockCameraPort: 9191 });

  const mock = args.has('--no-mock') ? null : await startMockNovatekServer({ port: 9191, sdDir });

  console.log('[local:dev] API      : http://127.0.0.1:8080');
  console.log('[local:dev] Web (HMR): http://localhost:4200  (login password: "viofosync")');
  if (mock) console.log(`[local:dev] Mock Cam : ${mock.url}`);

  const api = spawn(process.execPath, [path.join(root, 'apps/api/dist/main.js')], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      CONFIG_DIR: configDir,
      RECORDINGS: recordingsDir,
      WEB_HOST: '127.0.0.1',
      WEB_PORT: '8080',
    },
  });

  const web = spawn('npx', ['ng', 'serve', '--proxy-config', 'proxy.conf.mjs'], {
    cwd: path.join(root, 'apps/web'),
    stdio: 'inherit',
  });

  const shutdown = attachShutdownHandlers([web, api], mock);
  web.once('exit', () => void shutdown());
}

await main();
