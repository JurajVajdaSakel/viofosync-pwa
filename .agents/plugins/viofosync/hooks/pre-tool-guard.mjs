#!/usr/bin/env node
/**
 * Antigravity PreToolUse guardrail for ViofoSync.
 * - Denies writes to local secret files (.env, .dev.vars) except *.example templates.
 * - Denies introducing Angular DomSanitizer.bypassSecurityTrust* in frontend source.
 * - Denies introducing external runtime CDN URLs (unpkg/jsdelivr/cdnjs) in HTML files.
 * - Denies hardcoded secret keys in tracked MCP configuration files.
 * - Protects DESTRUCTIVE_CMDS denylist entries in packages/shared/src/novatek.ts.
 * - Forces explicit confirmation for docker push, force-push, and direct destructive Novatek HTTP calls.
 */
import fs from 'node:fs';
import path from 'node:path';

const REQUIRED_DESTRUCTIVE_CMDS = ['3010', '3011', '3013', '3018', '3023', '4003', '8230', '9316', '9317'];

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
if (!raw) {
  respond({ decision: 'ask' });
  process.exit(0);
}

let input;
try {
  input = JSON.parse(raw);
} catch {
  respond({ decision: 'ask' });
  process.exit(0);
}

const toolName = String(input?.toolCall?.name || '');
const args = input?.toolCall?.args || {};

if (toolName === 'write_file' || toolName === 'edit_file') {
  const targetPath = String(args.Path || args.path || '');
  const baseName = path.basename(targetPath).toLowerCase();
  const normalized = targetPath.replace(/\\/g, '/');

  // 1. Protect local secret files
  const isSecretFile =
    (baseName === '.dev.vars' ||
      baseName.startsWith('.dev.vars.') ||
      baseName === '.env' ||
      baseName.startsWith('.env.')) &&
    !baseName.endsWith('.example');

  if (isSecretFile) {
    respond({
      decision: 'deny',
      reason: `Blocked write to local secret file (${baseName}). Update ${baseName}.example instead or ask the user to edit local secrets manually.`,
    });
    process.exit(0);
  }

  // Gather candidate content across Content, Replacement, and Edits[]
  const chunks = [];
  if (typeof args.Content === 'string') chunks.push(args.Content);
  if (typeof args.Replacement === 'string') chunks.push(args.Replacement);
  if (Array.isArray(args.Edits)) {
    for (const edit of args.Edits) {
      if (edit && typeof edit.Replacement === 'string') chunks.push(edit.Replacement);
    }
  }
  const textToCheck = chunks.join('\n');

  // 2. Zero bypassSecurityTrust* in frontend source
  if (/(^|\/)(web\/static|apps\/web\/src)\//.test(normalized) && /bypassSecurityTrust/i.test(textToCheck)) {
    respond({
      decision: 'deny',
      reason:
        'ViofoSync security invariant: DomSanitizer.bypassSecurityTrust* is strictly forbidden in frontend source.',
    });
    process.exit(0);
  }

  // 3. Zero external runtime CDN URLs in HTML files (offline LAN / car hotspot safety)
  if (
    /(^|\/)(web\/static|apps\/web)\/.*\.html$/i.test(normalized) &&
    /https?:\/\/(unpkg\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com)\b/i.test(textToCheck)
  ) {
    respond({
      decision: 'deny',
      reason:
        'ViofoSync offline-LAN invariant: external runtime CDN assets (unpkg.com, cdn.jsdelivr.net, cdnjs.cloudflare.com) are forbidden in HTML. Bundle assets locally instead.',
    });
    process.exit(0);
  }

  // 4. Zero hardcoded secrets in tracked MCP configs
  if (
    /(mcp_config\.json|\.vscode\/mcp\.json)$/i.test(normalized) &&
    /(sk_live_|sk_test_|ghp_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,})/i.test(
      textToCheck,
    )
  ) {
    respond({
      decision: 'deny',
      reason: 'Blocked potential hardcoded secret inside tracked MCP configuration file.',
    });
    process.exit(0);
  }

  // 5. Protect DESTRUCTIVE_CMDS denylist in packages/shared/src/novatek.ts
  if (/(^|\/)packages\/shared\/src\/novatek\.ts$/.test(normalized)) {
    const checksDestructiveBlock =
      typeof args.Content === 'string' ||
      /DESTRUCTIVE_CMDS/.test(String(args.Target || '')) ||
      (Array.isArray(args.Edits) &&
        args.Edits.some((e) => e && /DESTRUCTIVE_CMDS/.test(String(e.Target || ''))));

    if (checksDestructiveBlock) {
      const missing = REQUIRED_DESTRUCTIVE_CMDS.filter(
        (id) => !new RegExp(`\\b${id}\\s*:`).test(textToCheck),
      );
      if (missing.length > 0) {
        respond({
          decision: 'deny',
          reason: `ViofoSync dashcam safety invariant: refusing change to DESTRUCTIVE_CMDS that omits required blocked Novatek command ID(s): ${missing.join(', ')}.`,
        });
        process.exit(0);
      }
    }
  }

  respond({ decision: 'ask' });
  process.exit(0);
}

if (toolName === 'run_command') {
  const cmd = String(args.CommandLine || args.command || '');

  const isDockerPush = /\bdocker\s+(?:buildx\s+)?(?:build\b[^\n]*--push|push)\b/i.test(cmd);
  const isForcePush = /\bgit\s+push\b[^\n]*(?:--force\b|--force-with-lease\b|(?:^|\s)-f(?:\s|$))/i.test(cmd);
  const isDestructiveNovatekHttp =
    /\b(curl|wget|httpie|http)\b/i.test(cmd) &&
    /\bcmd=(3010|3011|3013|3018|3023|4003|8230|9316|9317)\b/i.test(cmd);

  if (isDockerPush || isForcePush || isDestructiveNovatekHttp) {
    const reason = isDestructiveNovatekHttp
      ? 'Direct destructive Novatek camera HTTP command detected (cmd in DESTRUCTIVE_CMDS). Explicit user confirmation is required.'
      : isDockerPush
        ? 'Docker image push detected. Explicit user confirmation is required.'
        : 'Git force-push detected. Explicit user confirmation is required.';
    respond({ decision: 'force_ask', reason });
    process.exit(0);
  }

  respond({ decision: 'ask' });
  process.exit(0);
}

respond({ decision: 'ask' });
