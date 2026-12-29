import fs from 'node:fs';
import path from 'node:path';
import type BetterSqlite3 from 'better-sqlite3';

function safeUnlink(target: string): void {
  try {
    if (fs.existsSync(target)) fs.unlinkSync(target);
  } catch {
    // Non-fatal: missing or locked sidecar
  }
}

export function deriveArtifactPaths(recordingsRoot: string, clipId: number): string[] {
  const base = [
    path.join(recordingsRoot, '.thumbs', `${clipId}.jpg`),
    path.join(recordingsRoot, '.filmstrips', `${clipId}.jpg`),
    path.join(recordingsRoot, '.filmstrips', `${clipId}.json`),
    path.join(recordingsRoot, '.waveforms', `${clipId}.json`),
    path.join(recordingsRoot, '.proxies', `${clipId}_540p.mp4`),
  ];
  return base.flatMap((p) => [p, `${p}.fail`]);
}

/**
 * Removes a clip's video file, `.gpx` sidecar, all Phase 2 derived artifacts
 * (and `.fail` markers), and its rows across `derive_queue`, `clip_anomalies`,
 * `clip_waveforms`, and `clip_index`.
 */
export function purgeClipArtifactsAndRows(
  sqlite: BetterSqlite3.Database,
  recordingsRoot: string,
  clipId: number,
  clipPath: string,
): boolean {
  try {
    if (fs.existsSync(clipPath)) fs.unlinkSync(clipPath);
  } catch {
    return false;
  }
  safeUnlink(`${clipPath}.gpx`);
  for (const artifact of deriveArtifactPaths(recordingsRoot, clipId)) {
    safeUnlink(artifact);
  }
  sqlite.prepare('DELETE FROM derive_queue WHERE clip_id = ?').run(clipId);
  sqlite.prepare('DELETE FROM clip_anomalies WHERE clip_id = ?').run(clipId);
  sqlite.prepare('DELETE FROM clip_waveforms WHERE clip_id = ?').run(clipId);
  sqlite.prepare('DELETE FROM clip_index WHERE id = ?').run(clipId);
  return true;
}
