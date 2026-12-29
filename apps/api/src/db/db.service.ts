import fs from 'node:fs';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { defaultDbPath, migrateLegacyDbPath, runMigrations, warnIfNetworkVolume } from './migrator.js';
import { schema } from './schema.js';

export type AppDb = BetterSQLite3Database<typeof schema>;

@Injectable()
export class DbService implements OnModuleDestroy {
  readonly path: string;
  readonly sqlite: BetterSqlite3.Database;
  readonly db: AppDb;
  readonly backedUpV2: boolean;

  constructor() {
    this.path = defaultDbPath();
    migrateLegacyDbPath(this.path);
    warnIfNetworkVolume(this.path);
    fs.mkdirSync(path.dirname(this.path), { recursive: true });
    this.sqlite = new BetterSqlite3(this.path);
    const { backedUp } = runMigrations(this.sqlite, this.path);
    this.backedUpV2 = backedUp;
    this.db = drizzle(this.sqlite, { schema });
  }

  /**
   * Prune clip_index rows whose path is absent from `seenPaths` using a
   * temp table — safe even beyond SQLite's 32,766 bound-variable limit.
   */
  pruneClipIndexNotIn(seenPaths: Iterable<string>): number {
    const tx = this.sqlite.transaction((paths: Iterable<string>) => {
      this.sqlite.exec('DROP TABLE IF EXISTS temp._seen_paths');
      this.sqlite.exec('CREATE TEMP TABLE _seen_paths (path TEXT PRIMARY KEY)');
      const ins = this.sqlite.prepare('INSERT OR IGNORE INTO temp._seen_paths (path) VALUES (?)');
      for (const p of paths) {
        ins.run(p);
      }
      const res = this.sqlite
        .prepare('DELETE FROM clip_index WHERE path NOT IN (SELECT path FROM temp._seen_paths)')
        .run();
      this.sqlite.exec('DROP TABLE IF EXISTS temp._seen_paths');
      return res.changes;
    });
    return tx(seenPaths);
  }

  /**
   * Query rows matching a potentially large list of string values via json_each()
   * so we never emit unbounded `IN (?, ?, ...)` clauses.
   */
  queryByJsonList<T>(sqlWithPlaceholder: string, items: readonly string[]): T[] {
    if (items.length === 0) return [];
    return this.sqlite.prepare(sqlWithPlaceholder).all(JSON.stringify(items)) as T[];
  }

  onModuleDestroy(): void {
    try {
      this.sqlite.close();
    } catch {
      // Already closed
    }
  }
}
