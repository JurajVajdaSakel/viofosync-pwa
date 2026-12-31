import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateLegacyDbPath, runMigrations } from '../src/db/migrator.js';
import { DbService } from '../src/db/db.service.js';
import { SettingsService } from '../src/config/settings.service.js';
import { CamerasService } from '../src/cameras/cameras.service.js';

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.CONFIG_DIR;
  delete process.env.RECORDINGS;
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('db migrations & scale safety', () => {
  it('backs up an existing v2 DB to .v2.bak once, preserves rows, adds v3 tables, and seeds default camera', () => {
    const configDir = makeTmpDir('viofosync-cfg-');
    const recDir = makeTmpDir('viofosync-rec-');
    const dbPath = path.join(configDir, 'viofosync.db');

    // Create a minimal v2 DB (has clip_index, lacks cameras)
    const v2 = new BetterSqlite3(dbPath);
    v2.exec(`
      CREATE TABLE clip_index (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL UNIQUE,
        basename TEXT NOT NULL,
        group_name TEXT,
        timestamp INTEGER NOT NULL,
        camera TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        event_type TEXT,
        size_bytes INTEGER,
        has_gpx INTEGER NOT NULL DEFAULT 0,
        scanned_at INTEGER NOT NULL
      );
      INSERT INTO clip_index (path, basename, timestamp, camera, sequence, scanned_at)
      VALUES ('/recordings/2026_0315_120000_0001F.MP4', '2026_0315_120000_0001F.MP4', 1773576000, 'F', 1, 1773576000);
    `);
    v2.close();

    fs.writeFileSync(
      path.join(configDir, 'config.json'),
      JSON.stringify({ ADDRESS: '192.168.1.50', INSTANCE_NAME: 'Civic Si', PRIMARY_SCOPE: 'no_parking' }),
    );

    process.env.CONFIG_DIR = configDir;
    process.env.RECORDINGS = recDir;

    const dbService = new DbService();
    expect(dbService.backedUpV2).toBe(true);
    expect(fs.existsSync(`${dbPath}.v2.bak`)).toBe(true);

    const row = dbService.sqlite.prepare('SELECT basename, camera_id, event_kind, day_key FROM clip_index').get() as {
      basename: string;
      camera_id: number | null;
      event_kind: string | null;
      day_key: string | null;
    };
    expect(row.basename).toBe('2026_0315_120000_0001F.MP4');
    expect(row.camera_id).toBeNull();
    expect(row.day_key).toBe('2026-03-15');

    const indexes = (
      dbService.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>
    ).map((i) => i.name);
    expect(indexes).toContain('idx_clip_index_day');
    expect(indexes).toContain('idx_clip_index_camera');

    // Ensure v3 tables exist
    const tables = (
      dbService.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>
    ).map((t) => t.name);
    for (const t of ['cameras', 'clip_anomalies', 'clip_waveforms', 'editor_projects', 'share_links', 'push_subscriptions']) {
      expect(tables).toContain(t);
    }

    const settings = new SettingsService();
    const cams = new CamerasService(dbService, settings);
    cams.onModuleInit();
    const list = cams.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      name: 'Civic Si',
      address_primary: '192.168.1.50',
      primary_scope: 'no_parking',
      is_default: true,
    });

    // Second migration run should NOT report backedUp again
    const second = runMigrations(dbService.sqlite, dbPath);
    expect(second.backedUp).toBe(false);
    dbService.onModuleDestroy();
  });

  it('migrates legacy .viofosync.db from RECORDINGS to CONFIG_DIR', () => {
    const configDir = makeTmpDir('viofosync-cfg-');
    const recDir = makeTmpDir('viofosync-rec-');
    const legacy = path.join(recDir, '.viofosync.db');
    const newPath = path.join(configDir, 'viofosync.db');
    fs.writeFileSync(legacy, 'legacy-sqlite-placeholder');

    expect(migrateLegacyDbPath(newPath, recDir)).toBe(true);
    expect(fs.existsSync(newPath)).toBe(true);
    expect(fs.existsSync(`${legacy}.migrated`)).toBe(true);
  });

  it('prunes clip_index beyond SQLite 32,766 bound-variable limit using temp table', () => {
    const configDir = makeTmpDir('viofosync-cfg-');
    const recDir = makeTmpDir('viofosync-rec-');
    process.env.CONFIG_DIR = configDir;
    process.env.RECORDINGS = recDir;

    const dbService = new DbService();
    const total = 35_000;
    const tx = dbService.sqlite.transaction(() => {
      const ins = dbService.sqlite.prepare(
        'INSERT INTO clip_index (path, basename, timestamp, camera, sequence, scanned_at) VALUES (?, ?, ?, ?, ?, ?)',
      );
      for (let i = 0; i < total; i++) {
        ins.run(`/rec/clip_${i}.MP4`, `clip_${i}.MP4`, 1700000000 + i, 'F', i, 1700000000);
      }
    });
    tx();

    const seen: string[] = [];
    for (let i = 100; i < total; i++) seen.push(`/rec/clip_${i}.MP4`);

    const pruned = dbService.pruneClipIndexNotIn(seen);
    expect(pruned).toBe(100);
    const remaining = (dbService.sqlite.prepare('SELECT COUNT(*) AS n FROM clip_index').get() as { n: number }).n;
    expect(remaining).toBe(total - 100);
    dbService.onModuleDestroy();
  });

  it('adds brake_count and accel_count to existing journey_summaries and clears stale rows for rebuild', () => {
    const configDir = makeTmpDir('viofosync-cfg-');
    const dbPath = path.join(configDir, 'viofosync.db');
    const oldDb = new BetterSqlite3(dbPath);
    oldDb.exec(`
      CREATE TABLE journey_summaries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        day_key TEXT NOT NULL,
        camera_id INTEGER,
        journey_idx INTEGER NOT NULL,
        start_ts INTEGER NOT NULL,
        end_ts INTEGER NOT NULL,
        start_lat REAL NOT NULL,
        start_lon REAL NOT NULL,
        end_lat REAL NOT NULL,
        end_lon REAL NOT NULL,
        start_label TEXT,
        end_label TEXT,
        start_place_kind TEXT,
        end_place_kind TEXT,
        distance_m INTEGER NOT NULL,
        duration_s INTEGER NOT NULL,
        max_speed_mps REAL NOT NULL,
        avg_speed_mps REAL NOT NULL,
        anomaly_count INTEGER NOT NULL DEFAULT 0,
        clip_count INTEGER NOT NULL DEFAULT 0,
        preview_clip_id INTEGER,
        capture_keys_json TEXT NOT NULL
      );
      INSERT INTO journey_summaries (
        day_key, journey_idx, start_ts, end_ts, start_lat, start_lon, end_lat, end_lon,
        distance_m, duration_s, max_speed_mps, avg_speed_mps, anomaly_count, clip_count, capture_keys_json
      ) VALUES ('2026-12-30', 0, 100, 200, 43.7, -79.4, 43.71, -79.39, 1200, 100, 20, 12, 1, 2, '[]');
    `);
    runMigrations(oldDb, dbPath);
    const cols = (oldDb.prepare('PRAGMA table_info(journey_summaries)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('brake_count');
    expect(cols).toContain('accel_count');
    expect((oldDb.prepare('SELECT COUNT(*) AS n FROM journey_summaries').get() as { n: number }).n).toBe(0);
    oldDb.close();
  });
});
