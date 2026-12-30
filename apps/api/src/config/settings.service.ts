import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { Injectable } from '@nestjs/common';
import {
  EDITABLE_KEYS,
  MASKED_SECRET,
  RESTART_REQUIRED_KEYS,
  SettingsSchema,
  migrateLegacyProfileKeys,
  validateNewPassword,
  validatePartialSettings,
  type SettingsConfig,
} from '@viofosync/shared';

export type SettingsSubscriber = (keys: Set<string>, snap: SettingsSnapshot) => void;

export interface SettingsSnapshot extends SettingsConfig {
  is_unconfigured: boolean;
  password_required: boolean;
  recordings: string;
  config_path: string;
  gps_triage: boolean;
}

@Injectable()
export class SettingsService {
  readonly configDir: string;
  readonly configPath: string;
  readonly auditPath: string;
  readonly recordingsDir: string;
  private subscribers: SettingsSubscriber[] = [];
  private snapshot: SettingsSnapshot;

  constructor() {
    this.configDir = process.env.CONFIG_DIR ?? '/config';
    this.configPath = path.join(this.configDir, 'config.json');
    this.auditPath = path.join(this.configDir, 'settings-audit.log');
    this.recordingsDir = process.env.RECORDINGS ?? '/recordings';
    this.snapshot = this.loadSnapshot();
  }

  get(): SettingsSnapshot {
    return this.snapshot;
  }

  getReadonly(): {
    PUID: string;
    PGID: string;
    TZ: string;
    RECORDINGS: string;
    CONFIG_FILE: string;
  } {
    return {
      PUID: process.env.PUID ?? '',
      PGID: process.env.PGID ?? '',
      TZ: process.env.TZ ?? '',
      RECORDINGS: this.recordingsDir,
      CONFIG_FILE: this.configPath,
    };
  }

  toEditableView(snap: SettingsSnapshot = this.snapshot): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of EDITABLE_KEYS) {
      if (key === 'MQTT_PASSWORD') {
        out[key] = snap.MQTT_PASSWORD ? MASKED_SECRET : '';
      } else if (key === 'WEBHOOK_URL') {
        out[key] = snap.WEBHOOK_URL ? MASKED_SECRET : '';
      } else {
        out[key] = snap[key];
      }
    }
    return out;
  }

  getSchemaTypes(): Record<string, string> {
    const sample = SettingsSchema.parse({});
    const out: Record<string, string> = {};
    for (const key of EDITABLE_KEYS) {
      const val = sample[key];
      out[key] = Array.isArray(val) ? 'list' : val === null ? 'str' : typeof val;
    }
    return out;
  }

  getRestartRequiredKeys(keys?: Iterable<string>): string[] {
    if (!keys) return [...RESTART_REQUIRED_KEYS];
    const reqSet = new Set(RESTART_REQUIRED_KEYS);
    return [...new Set([...keys].filter((k) => reqSet.has(k)))].sort();
  }

  subscribe(cb: SettingsSubscriber): () => void {
    this.subscribers.push(cb);
    return () => {
      const idx = this.subscribers.indexOf(cb);
      if (idx >= 0) this.subscribers.splice(idx, 1);
    };
  }

  update(patch: Record<string, unknown>, actor = 'admin'): SettingsSnapshot {
    const coerced = validatePartialSettings(patch);
    const raw = this.readRawFile();
    if (!raw.SESSION_SECRET && this.snapshot?.SESSION_SECRET) {
      raw.SESSION_SECRET = this.snapshot.SESSION_SECRET;
    }
    const merged = { ...raw, ...coerced };
    const validated = SettingsSchema.parse(merged);
    this.writeRawFile(validated);
    this.snapshot = this.makeSnapshot(validated);
    const changed = new Set(Object.keys(coerced));
    this.audit(actor, changed);
    this.broadcast(changed);
    return this.snapshot;
  }

  setPassword(plaintext: string, actor = 'admin'): SettingsSnapshot {
    validateNewPassword(plaintext);
    const digest = bcrypt.hashSync(plaintext, 10);
    const raw = this.readRawFile();
    if (!raw.SESSION_SECRET && this.snapshot?.SESSION_SECRET) {
      raw.SESSION_SECRET = this.snapshot.SESSION_SECRET;
    }
    raw.WEB_PASSWORD_HASH = digest;
    const validated = SettingsSchema.parse(raw);
    this.writeRawFile(validated);
    this.snapshot = this.makeSnapshot(validated);
    const changed = new Set(['WEB_PASSWORD_HASH']);
    this.audit(actor, changed);
    this.broadcast(changed);
    return this.snapshot;
  }

  rotateSessionSecret(actor = 'admin'): string {
    const next = crypto.randomBytes(32).toString('hex');
    const raw = this.readRawFile();
    raw.SESSION_SECRET = next;
    const validated = SettingsSchema.parse(raw);
    this.writeRawFile(validated);
    this.snapshot = this.makeSnapshot(validated);
    const changed = new Set(['SESSION_SECRET']);
    this.audit(actor, changed);
    this.broadcast(changed);
    return next;
  }

  private readRawFile(): Record<string, unknown> {
    if (!fs.existsSync(this.configPath)) {
      return {};
    }
    const text = fs.readFileSync(this.configPath, 'utf8');
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, unknown>;
  }

  private writeRawFile(data: SettingsConfig): void {
    fs.mkdirSync(this.configDir, { recursive: true });
    const tmp = `${this.configPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.configPath);
  }

  private loadSnapshot(): SettingsSnapshot {
    let raw = this.readRawFile();
    let dirty = false;

    const migrated = migrateLegacyProfileKeys(raw);
    if (migrated.changed) {
      raw = migrated.data;
      dirty = true;
    }

    // Seed SESSION_SECRET once if missing (env fallback allowed only in memory)
    if (!raw.SESSION_SECRET || typeof raw.SESSION_SECRET !== 'string') {
      raw.SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
      dirty = fs.existsSync(this.configPath);
    }

    const parsed = SettingsSchema.parse(raw);
    if (dirty && fs.existsSync(this.configPath)) {
      try {
        this.writeRawFile(parsed);
      } catch {
        // Read-only config dir in tests/edge cases should not crash read
      }
    }
    return this.makeSnapshot(parsed);
  }

  private makeSnapshot(parsed: SettingsConfig): SettingsSnapshot {
    let passwordHash = parsed.WEB_PASSWORD_HASH;
    if (!passwordHash && process.env.WEB_PASSWORD) {
      passwordHash = bcrypt.hashSync(process.env.WEB_PASSWORD, 10);
    }
    const passwordRequired = !parsed.WEB_PASSWORD_DISABLED;
    const isUnconfigured = !passwordHash && passwordRequired;
    return {
      ...parsed,
      WEB_PASSWORD_HASH: passwordHash,
      SESSION_SECRET: parsed.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
      is_unconfigured: isUnconfigured,
      password_required: passwordRequired,
      recordings: this.recordingsDir,
      config_path: this.configPath,
      gps_triage: parsed.PRIMARY_GPS_TRIAGE || parsed.ALTERNATIVE_GPS_TRIAGE,
    };
  }

  private audit(actor: string, keys: Set<string>): void {
    try {
      fs.mkdirSync(this.configDir, { recursive: true });
      const line = `${new Date().toISOString()} actor=${actor} keys=${[...keys].sort().join(',')}\n`;
      fs.appendFileSync(this.auditPath, line);
    } catch {
      // Best-effort audit log
    }
  }

  private broadcast(keys: Set<string>): void {
    for (const cb of [...this.subscribers]) {
      try {
        cb(keys, this.snapshot);
      } catch {
        // Subscribers must not break settings updates
      }
    }
  }
}
