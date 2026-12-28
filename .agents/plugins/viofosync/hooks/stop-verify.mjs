#!/usr/bin/env node
/**
 * Antigravity Stop hook for ViofoSync.
 * Runs `scripts/verify-agentic-invariants.mjs` before ending a turn whenever
 * relevant files have uncommitted changes. Respects `continuationActive` so it
 * never loops.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function respond(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

const raw = readStdin().trim();
let input = {};
if (raw) {
  try {
    input = JSON.parse(raw);
  } catch {
    respond({ decision: 'stop' });
    process.exit(0);
  }
}

if (
  input.continuationActive ||
  (input.terminationReason && input.terminationReason !== 'NO_TOOL_CALL')
) {
  respond({ decision: 'stop' });
  process.exit(0);
}

const hookDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(hookDir, '..', '..', '..', '..');
const scriptPath = path.join(repoRoot, 'scripts', 'verify-agentic-invariants.mjs');

if (!fs.existsSync(scriptPath)) {
  respond({ decision: 'stop' });
  process.exit(0);
}

let changedFiles = [];
try {
  const statusOut = execFileSync('git', ['status', '--porcelain'], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 3000,
  });
  changedFiles = statusOut
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const entry = line.slice(3).trim();
      const arrowIdx = entry.lastIndexOf(' -> ');
      return (arrowIdx >= 0 ? entry.slice(arrowIdx + 4) : entry).replace(/^"|"$/g, '');
    });
} catch {
  respond({ decision: 'stop' });
  process.exit(0);
}

const relevantPattern =
  /^(\.agents\/|\.fallowrc\.jsonc|web\/static\/|viofosync_lib\/_control\.py|apps\/|packages\/|scripts\/verify-agentic-invariants\.mjs)/;

if (!changedFiles.some((file) => relevantPattern.test(file))) {
  respond({ decision: 'stop' });
  process.exit(0);
}

try {
  execFileSync(process.execPath, [scriptPath], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 10000,
  });
  respond({ decision: 'stop' });
} catch (err) {
  const detail = [err.stdout, err.stderr].filter(Boolean).join('\n').trim() || String(err.message);
  respond({
    decision: 'continue',
    reason: `ViofoSync invariant check failed (node scripts/verify-agentic-invariants.mjs). Please fix before finishing:\n${detail}`,
  });
}
