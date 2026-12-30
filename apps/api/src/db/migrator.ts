import fs from 'node:fs';
import path from 'node:path';
import type BetterSqlite3 from 'better-sqlite3';
import { resolveDayKey } from '@viofosync/shared';

const NETWORK_FSTYPES = new Set(['nfs', 'nfs4', 'cifs', 'smb', 'smbfs', 'fuse.sshfs']);

const V2_AND_V3_DDL = `
CREATE TABLE IF NOT EXISTS clip_index (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    path          TEXT NOT NULL UNIQUE,
    basename      TEXT NOT NULL,
    group_name    TEXT,
    timestamp     INTEGER NOT NULL,
    camera        TEXT NOT NULL,
    sequence      INTEGER NOT NULL,
    event_type    TEXT,
    size_bytes    INTEGER,
    has_gpx       INTEGER NOT NULL DEFAULT 0,
    gps_examined  INTEGER NOT NULL DEFAULT 0,
    locked        INTEGER NOT NULL DEFAULT 0,
    duration_s    REAL,
    scanned_at    INTEGER NOT NULL,
    camera_id     INTEGER,
    event_kind    TEXT,
    day_key       TEXT
);
CREATE INDEX IF NOT EXISTS idx_clip_index_ts ON clip_index(timestamp);
CREATE INDEX IF NOT EXISTS idx_clip_index_group ON clip_index(group_name);
CREATE INDEX IF NOT EXISTS idx_clip_index_basename ON clip_index(basename);

CREATE TABLE IF NOT EXISTS download_queue (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    filename              TEXT NOT NULL UNIQUE,
    source_dir            TEXT NOT NULL,
    remote_size           INTEGER,
    recorded_at           INTEGER,
    camera                TEXT,
    event_type            TEXT,
    state                 TEXT NOT NULL,
    priority              INTEGER NOT NULL DEFAULT 0,
    attempts              INTEGER NOT NULL DEFAULT 0,
    last_error            TEXT,
    last_attempt_at       INTEGER,
    enqueued_at           INTEGER NOT NULL,
    started_at            INTEGER,
    finished_at           INTEGER,
    manual                INTEGER NOT NULL DEFAULT 0,
    requested_at          INTEGER,
    skip_reason           TEXT,
    geofence_released_at  INTEGER,
    locked                INTEGER NOT NULL DEFAULT 0,
    triage_attempts       INTEGER NOT NULL DEFAULT 0,
    triage_last_attempt_at INTEGER,
    remote_complete       INTEGER,
    camera_id             INTEGER
);
CREATE INDEX IF NOT EXISTS idx_queue_state ON download_queue(state, priority DESC, enqueued_at ASC);

CREATE TABLE IF NOT EXISTS export_jobs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    type          TEXT NOT NULL,
    clip_ids      TEXT NOT NULL,
    state         TEXT NOT NULL,
    progress      REAL NOT NULL DEFAULT 0.0,
    output_path   TEXT,
    error         TEXT,
    created_at    INTEGER NOT NULL,
    started_at    INTEGER,
    finished_at   INTEGER,
    clip_start    INTEGER,
    clip_end      INTEGER,
    preset        TEXT,
    title         TEXT,
    project_id    INTEGER,
    encoder       TEXT,
    spec_json     TEXT,
    output_bytes  INTEGER
);

CREATE TABLE IF NOT EXISTS derive_queue (
    clip_id     INTEGER PRIMARY KEY,
    priority    INTEGER NOT NULL,
    state       TEXT NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 0,
    last_error  TEXT,
    enqueued_at INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_derive_state ON derive_queue(state, priority ASC, clip_id DESC);

CREATE TABLE IF NOT EXISTS kv (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS geocode_cache (
    lat_key     REAL NOT NULL,
    lon_key     REAL NOT NULL,
    label       TEXT NOT NULL,
    fetched_at  INTEGER NOT NULL,
    PRIMARY KEY (lat_key, lon_key)
);

CREATE TABLE IF NOT EXISTS app_log (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    ts        REAL    NOT NULL,
    levelno   INTEGER NOT NULL,
    level     TEXT    NOT NULL,
    logger    TEXT    NOT NULL,
    message   TEXT    NOT NULL,
    exc_text  TEXT
);
CREATE INDEX IF NOT EXISTS idx_app_log_levelno ON app_log(levelno, id DESC);

CREATE TABLE IF NOT EXISTS cameras (
    id                       INTEGER PRIMARY KEY AUTOINCREMENT,
    name                     TEXT NOT NULL,
    plate                    TEXT,
    color                    TEXT NOT NULL DEFAULT '#3b82f6',
    address_primary          TEXT,
    address_fallback         TEXT,
    primary_scope            TEXT NOT NULL DEFAULT 'everything',
    alternative_scope        TEXT NOT NULL DEFAULT 'everything',
    primary_gps_triage       INTEGER NOT NULL DEFAULT 0,
    alternative_gps_triage   INTEGER NOT NULL DEFAULT 0,
    retention_max_days       INTEGER NOT NULL DEFAULT 0,
    retention_quota_gb       INTEGER NOT NULL DEFAULT 0,
    delete_after_download    INTEGER NOT NULL DEFAULT 0,
    delete_ro_after_download INTEGER NOT NULL DEFAULT 0,
    is_default               INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS clip_anomalies (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    clip_id   INTEGER,
    queue_id  INTEGER,
    ts        INTEGER NOT NULL,
    kind      TEXT NOT NULL,
    peak_g    REAL NOT NULL,
    speed_mps REAL,
    lat       REAL,
    lon       REAL
);
CREATE INDEX IF NOT EXISTS idx_anomalies_clip ON clip_anomalies(clip_id);
CREATE INDEX IF NOT EXISTS idx_anomalies_queue ON clip_anomalies(queue_id);
CREATE INDEX IF NOT EXISTS idx_anomalies_ts ON clip_anomalies(ts);

CREATE TABLE IF NOT EXISTS clip_waveforms (
    clip_id    INTEGER PRIMARY KEY,
    path       TEXT NOT NULL,
    buckets    INTEGER NOT NULL,
    duration_s REAL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS editor_projects (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    camera_id    INTEGER,
    title        TEXT NOT NULL,
    date         TEXT,
    journey_idx  INTEGER,
    in_ts        INTEGER,
    out_ts       INTEGER,
    project_json TEXT NOT NULL,
    updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_editor_projects_updated ON editor_projects(updated_at DESC);

CREATE TABLE IF NOT EXISTS share_links (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash    TEXT NOT NULL UNIQUE,
    export_job_id INTEGER NOT NULL,
    expires_at    INTEGER NOT NULL,
    max_downloads INTEGER,
    downloads     INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_share_links_export ON share_links(export_job_id);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint   TEXT NOT NULL UNIQUE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    user_agent TEXT,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS journey_summaries (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    day_key           TEXT NOT NULL,
    camera_id         INTEGER,
    journey_idx       INTEGER NOT NULL,
    start_ts          INTEGER NOT NULL,
    end_ts            INTEGER NOT NULL,
    start_lat         REAL NOT NULL,
    start_lon         REAL NOT NULL,
    end_lat           REAL NOT NULL,
    end_lon           REAL NOT NULL,
    start_label       TEXT,
    end_label         TEXT,
    start_place_kind  TEXT,
    end_place_kind    TEXT,
    distance_m        INTEGER NOT NULL,
    duration_s        INTEGER NOT NULL,
    max_speed_mps     REAL NOT NULL,
    avg_speed_mps     REAL NOT NULL,
    anomaly_count     INTEGER NOT NULL DEFAULT 0,
    clip_count        INTEGER NOT NULL DEFAULT 0,
    preview_clip_id   INTEGER,
    capture_keys_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_journey_summaries_day_cam ON journey_summaries(day_key, camera_id);
CREATE INDEX IF NOT EXISTS idx_journey_summaries_start ON journey_summaries(start_ts DESC);
`;

export function defaultDbPath(configDir?: string): string {
  const dir = configDir ?? process.env.CONFIG_DIR ?? '/config';
  return path.join(dir, 'viofosync.db');
}

export function migrateLegacyDbPath(newPath: string, recordingsDir?: string): boolean {
  if (fs.existsSync(newPath)) return false;
  const legacyDir = recordingsDir ?? process.env.RECORDINGS ?? '/recordings';
  const legacyPath = path.join(legacyDir, '.viofosync.db');
  if (!fs.existsSync(legacyPath)) return false;

  fs.mkdirSync(path.dirname(newPath), { recursive: true });
  const tmp = `${newPath}.part`;
  fs.copyFileSync(legacyPath, tmp);
  fs.renameSync(tmp, newPath);

  for (const suffix of ['-wal', '-shm']) {
    const src = `${legacyPath}${suffix}`;
    if (fs.existsSync(src)) {
      try {
        fs.copyFileSync(src, `${newPath}${suffix}`);
      } catch {
        // SQLite can reconstruct WAL state from the main file
      }
    }
  }
  try {
    fs.renameSync(legacyPath, `${legacyPath}.migrated`);
  } catch {
    // Non-fatal
  }
  return true;
}

export function detectMountFstype(targetPath: string): string | null {
  try {
    if (!fs.existsSync('/proc/mounts')) return null;
    const resolved = path.resolve(targetPath);
    const mounts = fs.readFileSync('/proc/mounts', 'utf8').split('\n');
    let bestMount = '';
    let bestType: string | null = null;
    for (const line of mounts) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 3) continue;
      const mountPoint = parts[1].replace(/\\040/g, ' ');
      const fstype = parts[2].toLowerCase();
      if (resolved === mountPoint || resolved.startsWith(mountPoint === '/' ? '/' : `${mountPoint}/`)) {
        if (mountPoint.length >= bestMount.length) {
          bestMount = mountPoint;
          bestType = fstype;
        }
      }
    }
    return bestType;
  } catch {
    return null;
  }
}

export function warnIfNetworkVolume(dbPath: string, log: (msg: string) => void = console.warn): string | null {
  const fstype = detectMountFstype(path.dirname(dbPath));
  if (!fstype || !NETWORK_FSTYPES.has(fstype)) return null;
  log(
    `WARNING: state database is on a ${fstype} mount (${dbPath}). SQLite WAL mode is unsafe on network filesystems; point CONFIG_DIR at local storage.`,
  );
  return fstype;
}

function tableExists(sqlite: BetterSqlite3.Database, name: string): boolean {
  const row = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    .get(name);
  return Boolean(row);
}

function backfillClipDayKeys(sqlite: BetterSqlite3.Database): void {
  const nullDayRows = sqlite
    .prepare('SELECT id, basename, group_name, timestamp FROM clip_index WHERE day_key IS NULL')
    .all() as Array<{ id: number; basename: string; group_name: string | null; timestamp: number }>;
  if (nullDayRows.length === 0) return;
  const upd = sqlite.prepare('UPDATE clip_index SET day_key = ? WHERE id = ?');
  sqlite.transaction((rows: typeof nullDayRows) => {
    for (const r of rows) upd.run(resolveDayKey(r.basename, r.group_name, r.timestamp), r.id);
  })(nullDayRows);
}

function columnExists(sqlite: BetterSqlite3.Database, table: string, column: string): boolean {
  const rows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((r) => r.name === column);
}

/**
 * Creates a one-shot atomic backup `${dbPath}.v2.bak` when upgrading an
 * existing v2 database (has `clip_index`, lacks `cameras`), then runs
 * additive idempotent schema migrations.
 */
export function runMigrations(sqlite: BetterSqlite3.Database, dbPath: string): { backedUp: boolean } {
  let backedUp = false;
  const isExistingV2 = tableExists(sqlite, 'clip_index') && !tableExists(sqlite, 'cameras');
  const backupPath = `${dbPath}.v2.bak`;

  if (isExistingV2 && dbPath !== ':memory:' && fs.existsSync(dbPath) && !fs.existsSync(backupPath)) {
    const tmpBak = `${backupPath}.part`;
    sqlite.pragma('wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(dbPath, tmpBak);
    fs.renameSync(tmpBak, backupPath);
    backedUp = true;
  }

  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('busy_timeout = 30000');

  sqlite.exec(V2_AND_V3_DDL);

  // Ensure additive columns exist on pre-existing v2 tables
  const clipAdditions: Array<[string, string]> = [
    ['camera_id', 'INTEGER'],
    ['event_kind', 'TEXT'],
    ['day_key', 'TEXT'],
  ];
  for (const [col, def] of clipAdditions) {
    if (!columnExists(sqlite, 'clip_index', col)) {
      sqlite.exec(`ALTER TABLE clip_index ADD COLUMN ${col} ${def}`);
    }
  }

  const dqAdditions: Array<[string, string]> = [
    ['manual', 'INTEGER NOT NULL DEFAULT 0'],
    ['requested_at', 'INTEGER'],
    ['skip_reason', 'TEXT'],
    ['geofence_released_at', 'INTEGER'],
    ['locked', 'INTEGER NOT NULL DEFAULT 0'],
    ['triage_attempts', 'INTEGER NOT NULL DEFAULT 0'],
    ['triage_last_attempt_at', 'INTEGER'],
    ['remote_complete', 'INTEGER'],
    ['camera_id', 'INTEGER'],
  ];
  for (const [col, def] of dqAdditions) {
    if (!columnExists(sqlite, 'download_queue', col)) {
      sqlite.exec(`ALTER TABLE download_queue ADD COLUMN ${col} ${def}`);
    }
  }

  const clipIndexAdditions: Array<[string, string]> = [
    ['gps_examined', 'INTEGER NOT NULL DEFAULT 0'],
    ['locked', 'INTEGER NOT NULL DEFAULT 0'],
    ['duration_s', 'REAL'],
  ];
  for (const [col, def] of clipIndexAdditions) {
    if (!columnExists(sqlite, 'clip_index', col)) {
      sqlite.exec(`ALTER TABLE clip_index ADD COLUMN ${col} ${def}`);
    }
  }

  const exportJobAdditions: Array<[string, string]> = [
    ['preset', 'TEXT'],
    ['title', 'TEXT'],
    ['project_id', 'INTEGER'],
    ['encoder', 'TEXT'],
    ['spec_json', 'TEXT'],
    ['output_bytes', 'INTEGER'],
  ];
  for (const [col, def] of exportJobAdditions) {
    if (!columnExists(sqlite, 'export_jobs', col)) {
      sqlite.exec(`ALTER TABLE export_jobs ADD COLUMN ${col} ${def}`);
    }
  }

  // Create indexes after ensuring additive columns exist on upgraded v2 DBs
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_clip_index_day ON clip_index(day_key)');
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_clip_index_camera ON clip_index(camera_id)');
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_queue_camera ON download_queue(camera_id)');
  backfillClipDayKeys(sqlite);

  return { backedUp };
}
