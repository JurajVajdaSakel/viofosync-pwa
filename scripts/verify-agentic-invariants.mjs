#!/usr/bin/env node
/**
 * Verifies ViofoSync agentic, safety, and offline-LAN invariants:
 * 1. Valid JSON/JSONC in plugin manifests, hooks, MCP config, and .fallowrc.jsonc
 * 2. Valid YAML frontmatter (name + description) in every SKILL.md
 * 3. Secret-free MCP configuration
 * 4. Zero DomSanitizer.bypassSecurityTrust* in frontend source
 * 5. Zero external runtime CDN URLs (unpkg/jsdelivr/cdnjs) in HTML files
 * 6. Protected DESTRUCTIVE_CMDS denylist intact in viofosync_lib/_control.py
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];

function stripJsonComments(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function readJsonFile(relPath, jsonc = false) {
  const full = path.join(root, relPath);
  if (!fs.existsSync(full)) {
    errors.push(`Missing required config file: ${relPath}`);
    return null;
  }
  try {
    const raw = fs.readFileSync(full, 'utf8');
    return JSON.parse(jsonc ? stripJsonComments(raw) : raw);
  } catch (err) {
    errors.push(`Invalid JSON in ${relPath}: ${err.message}`);
    return null;
  }
}

function walkFiles(dir, predicate, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'vendor' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, predicate, acc);
    else if (predicate(full)) acc.push(full);
  }
  return acc;
}

// 1. JSON / JSONC configs
const pluginJson = readJsonFile('.agents/plugins/viofosync/plugin.json');
if (pluginJson) {
  for (const req of ['name', 'description']) {
    if (!pluginJson[req] || typeof pluginJson[req] !== 'string') {
      errors.push(`plugin.json missing string field "${req}"`);
    }
  }
}
readJsonFile('.agents/plugins/viofosync/hooks.json');
readJsonFile('.agents/plugins/viofosync/mcp_config.json');
readJsonFile('.fallowrc.jsonc', true);

// 2. Validate SKILL.md frontmatter across plugin & installed skills.sh skills
const skillFiles = [
  ...walkFiles(path.join(root, '.agents/plugins/viofosync/skills'), (f) => path.basename(f) === 'SKILL.md'),
  ...walkFiles(path.join(root, '.agents/skills'), (f) => path.basename(f) === 'SKILL.md'),
];
for (const file of skillFiles) {
  const rel = path.relative(root, file);
  const raw = fs.readFileSync(file, 'utf8');
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) {
    errors.push(`${rel}: missing YAML frontmatter block`);
    continue;
  }
  const block = fm[1];
  const hasName = /^name:\s*\S+/m.test(block);
  const hasDesc = /^description:\s*(?:\S|>-|\|)/m.test(block);
  if (!hasName) errors.push(`${rel}: frontmatter missing non-empty "name"`);
  if (!hasDesc) errors.push(`${rel}: frontmatter missing non-empty "description"`);
}

// 3. Secret-free MCP configs
for (const relPath of ['.agents/plugins/viofosync/mcp_config.json', '.vscode/mcp.json']) {
  const full = path.join(root, relPath);
  if (!fs.existsSync(full)) continue;
  const raw = fs.readFileSync(full, 'utf8');
  if (/(sk_live_|sk_test_|ghp_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,})/i.test(raw)) {
    errors.push(`Potential secret token detected in ${relPath}`);
  }
}

// 4. Zero bypassSecurityTrust* in frontend source
for (const srcDir of ['web/static', 'apps/web/src']) {
  for (const file of walkFiles(path.join(root, srcDir), (f) => /\.(js|ts|html)$/.test(f))) {
    const raw = fs.readFileSync(file, 'utf8');
    if (raw.includes('bypassSecurityTrust')) {
      errors.push(`Forbidden bypassSecurityTrust reference in ${path.relative(root, file)}`);
    }
  }
}

// 5. Zero external runtime CDN assets in HTML files
const cdnRe = /https?:\/\/(unpkg\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com)\b/i;
for (const htmlDir of ['web/static', 'apps/web']) {
  for (const file of walkFiles(path.join(root, htmlDir), (f) => /\.html$/i.test(f))) {
    const raw = fs.readFileSync(file, 'utf8');
    const hit = raw.match(cdnRe);
    if (hit) {
      errors.push(`External runtime CDN URL (${hit[0]}) found in ${path.relative(root, file)}`);
    }
  }
}

// 6. Protect DESTRUCTIVE_CMDS denylist in viofosync_lib/_control.py and packages/shared/src/novatek.ts
const requiredDestructiveIds = ['3010', '3011', '3013', '3018', '3023', '4003', '8230', '9316', '9317'];
const controlPath = path.join(root, 'viofosync_lib/_control.py');
if (fs.existsSync(controlPath)) {
  const raw = fs.readFileSync(controlPath, 'utf8');
  const blockMatch = raw.match(/DESTRUCTIVE_CMDS\s*:\s*dict\[int,\s*str\]\s*=\s*\{([\s\S]*?)\}/);
  if (!blockMatch) {
    errors.push('Could not locate DESTRUCTIVE_CMDS dict in viofosync_lib/_control.py');
  } else {
    for (const id of requiredDestructiveIds) {
      if (!new RegExp(`\\b${id}\\s*:`).test(blockMatch[1])) {
        errors.push(`DESTRUCTIVE_CMDS in viofosync_lib/_control.py missing required ID ${id}`);
      }
    }
  }
}

const tsNovatekPath = path.join(root, 'packages/shared/src/novatek.ts');
if (fs.existsSync(tsNovatekPath)) {
  const raw = fs.readFileSync(tsNovatekPath, 'utf8');
  const blockMatch = raw.match(/DESTRUCTIVE_CMDS\s*(?::\s*Record<[^>]+>)?\s*=\s*\{([\s\S]*?)\}/);
  if (!blockMatch) {
    errors.push('Could not locate DESTRUCTIVE_CMDS object in packages/shared/src/novatek.ts');
  } else {
    for (const id of requiredDestructiveIds) {
      if (!new RegExp(`\\b${id}\\s*:`).test(blockMatch[1])) {
        errors.push(`DESTRUCTIVE_CMDS in packages/shared/src/novatek.ts missing required ID ${id}`);
      }
    }
  }
}

if (errors.length > 0) {
  for (const err of errors) console.error(`[agentic-check] FAIL: ${err}`);
  process.exit(1);
}

console.log(
  `[agentic-check] OK — validated plugin manifests, ${skillFiles.length} skills, secret-free MCP config, zero bypassSecurityTrust, zero external CDN HTML refs, and DESTRUCTIVE_CMDS denylist.`,
);
