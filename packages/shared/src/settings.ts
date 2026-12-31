import { z } from 'zod';

export const MASKED_SECRET = '••••••••';

export const SYNC_SCOPES = ['everything', 'no_parking', 'ro_only', 'nothing'] as const;
export type SyncScope = (typeof SYNC_SCOPES)[number];

export const GROUPING_OPTIONS = ['none', 'daily', 'weekly', 'monthly', 'yearly'] as const;
export const LISTING_MODE_OPTIONS = ['auto', 'html', 'paged', 'xml'] as const;
export type ListingMode = (typeof LISTING_MODE_OPTIONS)[number];
export const ENCODER_OPTIONS = ['auto', 'software', 'videotoolbox', 'nvenc', 'qsv', 'vaapi'] as const;
export const PIP_POSITION_OPTIONS = ['top_right', 'top_left', 'bottom_right', 'bottom_left'] as const;
export const DISTANCE_UNIT_OPTIONS = ['km', 'miles'] as const;
export const THEME_OPTIONS = ['system', 'light', 'dark'] as const;

export type ExportEncoderPref = (typeof ENCODER_OPTIONS)[number];
export type PipPosition = (typeof PIP_POSITION_OPTIONS)[number];
export type DistanceUnits = (typeof DISTANCE_UNIT_OPTIONS)[number];
export type ThemeMode = (typeof THEME_OPTIONS)[number];

const HOSTNAME_RE = /^(?=.{1,253}$)([a-zA-Z0-9][a-zA-Z0-9-]{0,62})(\.[a-zA-Z0-9][a-zA-Z0-9-]{0,62})*$/;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const MQTT_NODE_ID_RE = /^[a-z0-9_]{1,32}$/;

function isValidHostOrIp(v: string): boolean {
  return IPV4_RE.test(v) || HOSTNAME_RE.test(v) || v.includes(':');
}

export const LocationSchema = z
  .object({
    name: z.string().default('Home'),
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
    radius_m: z.number().int().min(5).max(500).default(30),
    exclude_recordings: z.boolean().default(false),
    is_home: z.boolean().default(false),
  })
  .strict();

export type LocationPlace = z.infer<typeof LocationSchema>;

export function normalizeLocations(items: readonly Partial<LocationPlace>[]): LocationPlace[] {
  const out: LocationPlace[] = items.map((it) => ({
    name: it.name ?? 'Home',
    lat: Number(it.lat),
    lon: Number(it.lon),
    radius_m: it.radius_m ?? 30,
    exclude_recordings: Boolean(it.exclude_recordings),
    is_home: Boolean(it.is_home),
  }));
  const homeIndices = out.map((it, idx) => (it.is_home ? idx : -1)).filter((i) => i >= 0);
  if (out.length > 0 && homeIndices.length === 0) {
    out[0].is_home = true;
  } else if (homeIndices.length > 1) {
    for (let i = 1; i < homeIndices.length; i++) {
      out[homeIndices[i]].is_home = false;
    }
  }
  return out;
}

const optionalAddressSchema = z
  .union([z.string(), z.null()])
  .default(null)
  .transform((v) => {
    if (v === null) return null;
    const trimmed = v.trim();
    return trimmed === '' ? null : trimmed;
  })
  .refine((v) => v === null || isValidHostOrIp(v), {
    message: 'not a valid hostname or IP',
  });

export const SettingsSchema = z
  .object({
    ADDRESS: optionalAddressSchema,
    ADDRESS_FALLBACK: optionalAddressSchema,
    IMPORT_PATH: z
      .string()
      .default('')
      .transform((v) => v.trim()),
    WEB_PASSWORD_HASH: z.string().default(''),
    WEB_PASSWORD_DISABLED: z.boolean().default(false),
    SESSION_SECRET: z.string().default(''),
    INSTANCE_NAME: z
      .string()
      .default('viofosync')
      .transform((v) => v.trim() || 'viofosync')
      .refine((v) => v.length <= 40, {
        message: 'INSTANCE_NAME must be 40 characters or fewer',
      }),
    GROUPING: z.enum(GROUPING_OPTIONS).default('daily'),
    HTML: z.boolean().default(true),
    LISTING_MODE: z.enum(LISTING_MODE_OPTIONS).default('auto'),
    SYNC_SSD_ENABLED: z.boolean().default(false),
    AUTO_SYNC_CAMERA_CLOCK: z.boolean().default(false),
    AUTO_POWER_OFF_AFTER_SYNC: z.boolean().default(false),
    GPS_EXTRACT: z.boolean().default(true),
    DERIVE_THUMBS_EAGER: z.boolean().default(true),
    DERIVE_FILMSTRIPS_EAGER: z.boolean().default(false),
    DERIVE_PROXIES_EAGER: z.boolean().default(false),
    ANOMALY_BRAKE_G: z.number().min(-2.0).max(-0.1).default(-0.45),
    DELETE_AFTER_DOWNLOAD: z.boolean().default(false),
    DELETE_RO_AFTER_DOWNLOAD: z.boolean().default(false),
    TIMEOUT: z.number().int().min(1).max(60).default(10),
    DOWNLOAD_ATTEMPTS: z.number().int().min(1).max(10).default(3),
    MAX_DOWNLOAD_ATTEMPTS: z.number().int().min(1).max(20).default(5),
    SYNC_INTERVAL: z.number().int().min(60).max(86400).default(600),
    ENABLE_SCHEDULED_SYNC: z.boolean().default(true),
    PRIMARY_SCOPE: z.enum(SYNC_SCOPES).default('everything'),
    PRIMARY_GPS_TRIAGE: z.boolean().default(false),
    ALTERNATIVE_SCOPE: z.enum(SYNC_SCOPES).default('everything'),
    ALTERNATIVE_GPS_TRIAGE: z.boolean().default(false),
    LOCATIONS: z.array(LocationSchema).default([]).transform(normalizeLocations),
    RETENTION_MAX_DAYS: z.number().int().min(0).max(3650).default(0),
    RETENTION_DISK_PCT: z.number().int().min(0).max(99).default(0),
    RETENTION_PROTECT_RO: z.boolean().default(true),
    RECORDINGS_QUOTA_GB: z.number().int().min(0).max(1_048_576).default(0),
    DISK_CRITICAL_PCT: z.number().int().min(0).max(100).default(95),
    WEB_HOST: z.string().default('0.0.0.0'),
    WEB_PORT: z.number().int().min(1).max(65535).default(8080),
    EXPORT_ENCODER: z.enum(ENCODER_OPTIONS).default('auto'),
    PIP_POSITION: z.enum(PIP_POSITION_OPTIONS).default('top_right'),
    NOMINATIM_EMAIL: z
      .string()
      .default('')
      .refine((v) => v === '' || (v.includes('@') && !v.includes(' ')), {
        message: 'not a valid email address',
      }),
    GEOCODE_ENABLED: z.boolean().default(true),
    DISTANCE_UNITS: z.enum(DISTANCE_UNIT_OPTIONS).default('km'),
    THEME: z.enum(THEME_OPTIONS).default('dark'),
    MQTT_ENABLED: z.boolean().default(false),
    MQTT_HOST: z
      .string()
      .default('')
      .transform((v) => v.trim())
      .refine((v) => v === '' || isValidHostOrIp(v), {
        message: 'not a valid MQTT host',
      }),
    MQTT_PORT: z.number().int().min(1).max(65535).default(1883),
    MQTT_USERNAME: z.string().default(''),
    MQTT_PASSWORD: z.string().default(''),
    MQTT_TLS: z.boolean().default(false),
    MQTT_CLIENT_ID: z.string().default(''),
    MQTT_DISCOVERY_PREFIX: z
      .string()
      .default('homeassistant')
      .refine((v) => v.length > 0 && !v.startsWith('/') && !v.endsWith('/'), {
        message: "MQTT_DISCOVERY_PREFIX must be non-empty and must not start/end with '/'",
      }),
    MQTT_NODE_ID: z
      .string()
      .regex(MQTT_NODE_ID_RE, {
        message: 'MQTT_NODE_ID must match [a-z0-9_]{1,32}',
      })
      .default('viofosync'),
    MQTT_DISCOVERY_ENABLED: z.boolean().default(true),
    MQTT_QOS: z.union([z.literal(0), z.literal(1), z.literal(2)]).default(1),
    LOW_VOLTAGE_ALERT_V: z.number().min(0).max(30).default(0),
    WEBHOOK_URL: z.string().default(''),
    WEBHOOK_EVENTS: z.array(z.string()).default([]),
  })
  .superRefine((data, ctx) => {
    if (data.MQTT_ENABLED && !data.MQTT_HOST) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MQTT_HOST'],
        message: 'MQTT_HOST is required when MQTT_ENABLED is true',
      });
    }
    if (data.DISK_CRITICAL_PCT !== 0 && data.RETENTION_DISK_PCT > data.DISK_CRITICAL_PCT) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DISK_CRITICAL_PCT'],
        message: `DISK_CRITICAL_PCT (${data.DISK_CRITICAL_PCT}) must be >= RETENTION_DISK_PCT (${data.RETENTION_DISK_PCT})`,
      });
    }
  });

export type SettingsConfig = z.infer<typeof SettingsSchema>;

export const EDITABLE_KEYS: readonly (keyof SettingsConfig)[] = [
  'ADDRESS',
  'ADDRESS_FALLBACK',
  'IMPORT_PATH',
  'INSTANCE_NAME',
  'GROUPING',
  'HTML',
  'LISTING_MODE',
  'SYNC_SSD_ENABLED',
  'AUTO_SYNC_CAMERA_CLOCK',
  'AUTO_POWER_OFF_AFTER_SYNC',
  'GPS_EXTRACT',
  'DERIVE_THUMBS_EAGER',
  'DERIVE_FILMSTRIPS_EAGER',
  'DERIVE_PROXIES_EAGER',
  'ANOMALY_BRAKE_G',
  'DELETE_AFTER_DOWNLOAD',
  'DELETE_RO_AFTER_DOWNLOAD',
  'TIMEOUT',
  'DOWNLOAD_ATTEMPTS',
  'MAX_DOWNLOAD_ATTEMPTS',
  'SYNC_INTERVAL',
  'ENABLE_SCHEDULED_SYNC',
  'WEB_HOST',
  'WEB_PORT',
  'EXPORT_ENCODER',
  'PIP_POSITION',
  'NOMINATIM_EMAIL',
  'GEOCODE_ENABLED',
  'PRIMARY_SCOPE',
  'PRIMARY_GPS_TRIAGE',
  'ALTERNATIVE_SCOPE',
  'ALTERNATIVE_GPS_TRIAGE',
  'LOCATIONS',
  'RETENTION_MAX_DAYS',
  'RETENTION_DISK_PCT',
  'RETENTION_PROTECT_RO',
  'RECORDINGS_QUOTA_GB',
  'DISK_CRITICAL_PCT',
  'DISTANCE_UNITS',
  'THEME',
  'MQTT_ENABLED',
  'MQTT_HOST',
  'MQTT_PORT',
  'MQTT_USERNAME',
  'MQTT_PASSWORD',
  'MQTT_TLS',
  'MQTT_CLIENT_ID',
  'MQTT_DISCOVERY_PREFIX',
  'MQTT_NODE_ID',
  'MQTT_DISCOVERY_ENABLED',
  'MQTT_QOS',
  'LOW_VOLTAGE_ALERT_V',
  'WEBHOOK_URL',
  'WEBHOOK_EVENTS',
] as const;

export const RESTART_REQUIRED_KEYS: readonly string[] = ['WEB_HOST', 'WEB_PORT'];

const EDITABLE_KEY_SET = new Set<string>(EDITABLE_KEYS);

function asBool(v: unknown): boolean {
  if (typeof v === 'string') {
    return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
  }
  return Boolean(v);
}

/**
 * Folds pre-2026-09 global SYNC_RO_ONLY / GPS_TRIAGE keys into per-connection
 * PRIMARY_* and ALTERNATIVE_* keys without overwriting already-present keys.
 */
export function migrateLegacyProfileKeys(data: Record<string, unknown>): {
  data: Record<string, unknown>;
  changed: boolean;
} {
  if (!('SYNC_RO_ONLY' in data) && !('GPS_TRIAGE' in data)) {
    return { data, changed: false };
  }
  const out = { ...data };
  if ('SYNC_RO_ONLY' in out) {
    const scope: SyncScope = asBool(out.SYNC_RO_ONLY) ? 'ro_only' : 'everything';
    if (!('PRIMARY_SCOPE' in out)) out.PRIMARY_SCOPE = scope;
    if (!('ALTERNATIVE_SCOPE' in out)) out.ALTERNATIVE_SCOPE = scope;
    delete out.SYNC_RO_ONLY;
  }
  if ('GPS_TRIAGE' in out) {
    const triage = asBool(out.GPS_TRIAGE);
    if (!('PRIMARY_GPS_TRIAGE' in out)) out.PRIMARY_GPS_TRIAGE = triage;
    if (!('ALTERNATIVE_GPS_TRIAGE' in out)) out.ALTERNATIVE_GPS_TRIAGE = triage;
    delete out.GPS_TRIAGE;
  }
  return { data: out, changed: true };
}

export function validateNewPassword(password: string): void {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }
  if (password.length > 128) {
    throw new Error('Password must be 128 characters or fewer');
  }
}

export function validatePartialSettings(patch: Record<string, unknown>): Record<string, unknown> {
  if ('WEB_PASSWORD' in patch || 'WEB_PASSWORD_HASH' in patch || 'WEB_PASSWORD_DISABLED' in patch || 'SESSION_SECRET' in patch) {
    throw new Error('Password and session secret cannot be updated via settings PUT');
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!EDITABLE_KEY_SET.has(key)) {
      throw new Error(`Unknown or read-only setting: ${key}`);
    }
    if ((key === 'MQTT_PASSWORD' || key === 'WEBHOOK_URL') && value === MASKED_SECRET) {
      continue;
    }
    out[key] = value;
  }
  return out;
}
