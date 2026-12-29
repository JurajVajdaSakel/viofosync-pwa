import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// ---- Existing v2 tables (preserved verbatim + nullable additive v3 cols) ----

export const clipIndex = sqliteTable(
  'clip_index',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    path: text('path').notNull().unique(),
    basename: text('basename').notNull(),
    group_name: text('group_name'),
    timestamp: integer('timestamp').notNull(),
    camera: text('camera').notNull(),
    sequence: integer('sequence').notNull(),
    event_type: text('event_type'),
    size_bytes: integer('size_bytes'),
    has_gpx: integer('has_gpx').notNull().default(0),
    gps_examined: integer('gps_examined').notNull().default(0),
    locked: integer('locked').notNull().default(0),
    duration_s: real('duration_s'),
    scanned_at: integer('scanned_at').notNull(),
    // Additive v3 columns
    camera_id: integer('camera_id'),
    event_kind: text('event_kind'),
  },
  (table) => [
    index('idx_clip_index_ts').on(table.timestamp),
    index('idx_clip_index_group').on(table.group_name),
    index('idx_clip_index_basename').on(table.basename),
  ],
);

export const downloadQueue = sqliteTable(
  'download_queue',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    filename: text('filename').notNull().unique(),
    source_dir: text('source_dir').notNull(),
    remote_size: integer('remote_size'),
    recorded_at: integer('recorded_at'),
    camera: text('camera'),
    event_type: text('event_type'),
    state: text('state').notNull(),
    priority: integer('priority').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    last_error: text('last_error'),
    last_attempt_at: integer('last_attempt_at'),
    enqueued_at: integer('enqueued_at').notNull(),
    started_at: integer('started_at'),
    finished_at: integer('finished_at'),
    manual: integer('manual').notNull().default(0),
    requested_at: integer('requested_at'),
    skip_reason: text('skip_reason'),
    geofence_released_at: integer('geofence_released_at'),
    locked: integer('locked').notNull().default(0),
    triage_attempts: integer('triage_attempts').notNull().default(0),
    triage_last_attempt_at: integer('triage_last_attempt_at'),
    remote_complete: integer('remote_complete'),
  },
  (table) => [index('idx_queue_state').on(table.state, table.priority, table.enqueued_at)],
);

export const exportJobs = sqliteTable('export_jobs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  type: text('type').notNull(),
  clip_ids: text('clip_ids').notNull(),
  state: text('state').notNull(),
  progress: real('progress').notNull().default(0.0),
  output_path: text('output_path'),
  error: text('error'),
  created_at: integer('created_at').notNull(),
  started_at: integer('started_at'),
  finished_at: integer('finished_at'),
  clip_start: integer('clip_start'),
  clip_end: integer('clip_end'),
  // Additive v3 columns
  preset: text('preset'),
  title: text('title'),
  project_id: integer('project_id'),
  encoder: text('encoder'),
  spec_json: text('spec_json'),
  output_bytes: integer('output_bytes'),
});

export const deriveQueue = sqliteTable(
  'derive_queue',
  {
    clip_id: integer('clip_id').primaryKey(),
    priority: integer('priority').notNull(),
    state: text('state').notNull(),
    attempts: integer('attempts').notNull().default(0),
    last_error: text('last_error'),
    enqueued_at: integer('enqueued_at').notNull(),
    updated_at: integer('updated_at').notNull(),
  },
  (table) => [index('idx_derive_state').on(table.state, table.priority, table.clip_id)],
);

export const kv = sqliteTable('kv', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const geocodeCache = sqliteTable(
  'geocode_cache',
  {
    lat_key: real('lat_key').notNull(),
    lon_key: real('lon_key').notNull(),
    label: text('label').notNull(),
    fetched_at: integer('fetched_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.lat_key, table.lon_key] })],
);

export const appLog = sqliteTable(
  'app_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ts: real('ts').notNull(),
    levelno: integer('levelno').notNull(),
    level: text('level').notNull(),
    logger: text('logger').notNull(),
    message: text('message').notNull(),
    exc_text: text('exc_text'),
  },
  (table) => [index('idx_app_log_levelno').on(table.levelno, table.id)],
);

// ---- Additive v3 tables ----

export const cameras = sqliteTable('cameras', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  plate: text('plate'),
  color: text('color').notNull().default('#3b82f6'),
  address_primary: text('address_primary'),
  address_fallback: text('address_fallback'),
  primary_scope: text('primary_scope').notNull().default('everything'),
  alternative_scope: text('alternative_scope').notNull().default('everything'),
  primary_gps_triage: integer('primary_gps_triage').notNull().default(0),
  alternative_gps_triage: integer('alternative_gps_triage').notNull().default(0),
  retention_max_days: integer('retention_max_days').notNull().default(0),
  retention_quota_gb: integer('retention_quota_gb').notNull().default(0),
  delete_after_download: integer('delete_after_download').notNull().default(0),
  delete_ro_after_download: integer('delete_ro_after_download').notNull().default(0),
  is_default: integer('is_default').notNull().default(0),
});

export const clipAnomalies = sqliteTable(
  'clip_anomalies',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    clip_id: integer('clip_id'),
    queue_id: integer('queue_id'),
    ts: integer('ts').notNull(),
    kind: text('kind').notNull(), // hard_brake | hard_accel | sharp_turn | impact_e
    peak_g: real('peak_g').notNull(),
    speed_mps: real('speed_mps'),
    lat: real('lat'),
    lon: real('lon'),
  },
  (table) => [
    index('idx_anomalies_clip').on(table.clip_id),
    index('idx_anomalies_queue').on(table.queue_id),
    index('idx_anomalies_ts').on(table.ts),
  ],
);

export const clipWaveforms = sqliteTable('clip_waveforms', {
  clip_id: integer('clip_id').primaryKey(),
  path: text('path').notNull(),
  buckets: integer('buckets').notNull(),
  duration_s: real('duration_s'),
  updated_at: integer('updated_at').notNull(),
});

export const editorProjects = sqliteTable(
  'editor_projects',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    camera_id: integer('camera_id'),
    title: text('title').notNull(),
    date: text('date'),
    journey_idx: integer('journey_idx'),
    in_ts: integer('in_ts'),
    out_ts: integer('out_ts'),
    project_json: text('project_json').notNull(),
    updated_at: integer('updated_at').notNull(),
  },
  (table) => [index('idx_editor_projects_updated').on(table.updated_at)],
);

export const shareLinks = sqliteTable(
  'share_links',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    token_hash: text('token_hash').notNull().unique(),
    export_job_id: integer('export_job_id').notNull(),
    expires_at: integer('expires_at').notNull(),
    max_downloads: integer('max_downloads'),
    downloads: integer('downloads').notNull().default(0),
    created_at: integer('created_at').notNull(),
  },
  (table) => [index('idx_share_links_export').on(table.export_job_id)],
);

export const pushSubscriptions = sqliteTable('push_subscriptions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  user_agent: text('user_agent'),
  created_at: integer('created_at').notNull(),
});

export const schema = {
  clipIndex,
  downloadQueue,
  exportJobs,
  deriveQueue,
  kv,
  geocodeCache,
  appLog,
  cameras,
  clipAnomalies,
  clipWaveforms,
  editorProjects,
  shareLinks,
  pushSubscriptions,
};
