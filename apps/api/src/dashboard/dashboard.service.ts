import { Inject, Injectable } from '@nestjs/common';
import {
  isRoSource,
  pairSlotOf,
  type AnomalyKind,
  type ArchiveSummaryDto,
  type DashboardDto,
  type DashboardIncidentItemDto,
  type DashboardJourneyMapDto,
  type DashboardLogsSummaryDto,
  type DashboardQueueSummaryDto,
  type JourneyListItemDto,
  type LogEntryDto,
} from '@viofosync/shared';
import { ArchiveService } from '../archive/archive.service.js';
import { SettingsService } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { haversineMeters } from '../gps/mp4-gps.js';
import { HubService } from '../hub/hub.service.js';
import { MqttService } from '../mqtt/mqtt.service.js';
import { StorageService } from '../storage/storage.service.js';

const SQL_DAY_EXPR = "COALESCE(day_key, date(timestamp, 'unixepoch', 'localtime'))";
const SQL_CLIP_DAY_EXPR = "COALESCE(c.day_key, date(c.timestamp, 'unixepoch', 'localtime'))";

interface AnomalyRow {
  clip_id: number;
  day: string;
  ts: number;
  kind: AnomalyKind;
  peak_g: number;
  speed_mps: number | null;
  lat: number | null;
  lon: number | null;
  basename: string;
  path: string;
  camera: string;
  event_type: string | null;
  event_kind: string | null;
  locked: number;
}

interface ProtectedClipRow {
  id: number;
  day: string;
  timestamp: number;
  basename: string;
  path: string;
  camera: string;
  event_type: string | null;
  event_kind: string | null;
  locked: number;
}

interface IncidentCandidate extends DashboardIncidentItemDto {
  slot: string;
  hasAnomaly: boolean;
}

function localMidnightEpochSec(): number {
  const now = new Date();
  return Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000);
}

@Injectable()
export class DashboardService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(HubService) private readonly hub: HubService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(ArchiveService) private readonly archive: ArchiveService,
    @Inject(ExportsService) private readonly exportsSvc: ExportsService,
    @Inject(MqttService) private readonly mqtt: MqttService,
  ) {}

  getDashboard(cameraId?: number): DashboardDto {
    const snap = this.settings.get();
    const recentJourneys = this.archive.listJourneys({ cameraId, limit: 5 }).journeys;
    return {
      generated_at: Math.floor(Date.now() / 1000),
      camera_id: cameraId ?? null,
      distance_units: snap.DISTANCE_UNITS,
      sync: this.hub.lastState,
      queue: this.getQueueSummary(cameraId),
      storage: this.storage.getUsage(),
      archive: this.getArchiveSummary(cameraId),
      recent_journeys: recentJourneys,
      latest_journey_map: this.getLatestJourneyMap(recentJourneys[0], cameraId),
      recent_incidents: this.getRecentIncidents(cameraId),
      recent_exports: this.exportsSvc.listJobs(5),
      mqtt: this.mqtt.getStatus(),
      mqtt_enabled: Boolean(snap.MQTT_ENABLED && snap.MQTT_HOST),
      logs: this.getLogsSummary(),
    };
  }

  private getArchiveSummary(cameraId?: number): ArchiveSummaryDto {
    if (!cameraId) return this.archive.getSummary();
    const row = this.db.sqlite
      .prepare(
        `SELECT
          COUNT(*) AS clip_count,
          COALESCE(SUM(size_bytes), 0) AS total_bytes,
          COUNT(DISTINCT ${SQL_DAY_EXPR}) AS day_count,
          MAX(${SQL_DAY_EXPR}) AS latest_day
         FROM clip_index
         WHERE camera_id = ?`,
      )
      .get(cameraId) as { clip_count: number; total_bytes: number; day_count: number; latest_day: string | null };
    const anomalyRow = this.db.sqlite
      .prepare(
        `SELECT COUNT(*) AS n
         FROM clip_anomalies a
         JOIN clip_index c ON c.id = a.clip_id
         WHERE c.camera_id = ?`,
      )
      .get(cameraId) as { n: number };
    return {
      clip_count: row.clip_count ?? 0,
      total_bytes: row.total_bytes ?? 0,
      day_count: row.day_count ?? 0,
      anomaly_count: anomalyRow.n ?? 0,
      latest_day: row.latest_day ?? null,
    };
  }

  private getQueueSummary(cameraId?: number): DashboardQueueSummaryDto {
    const midnight = localMidnightEpochSec();
    const whereSql = cameraId ? 'WHERE camera_id = ?' : '';
    const params: unknown[] = cameraId ? [midnight, cameraId] : [midnight];
    const row = this.db.sqlite
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN state IN ('pending', 'downloading') THEN 1 ELSE 0 END), 0) AS pending_count,
          COALESCE(SUM(CASE WHEN state IN ('pending', 'downloading') THEN COALESCE(remote_size, 0) ELSE 0 END), 0) AS pending_bytes,
          COALESCE(SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END), 0) AS failed_count,
          COALESCE(SUM(CASE WHEN state = 'skipped' THEN 1 ELSE 0 END), 0) AS skipped_count,
          COALESCE(SUM(CASE WHEN state = 'done' AND finished_at >= ? THEN 1 ELSE 0 END), 0) AS done_today_count
         FROM download_queue ${whereSql}`,
      )
      .get(...params) as DashboardQueueSummaryDto;
    return {
      pending_count: row.pending_count ?? 0,
      pending_bytes: row.pending_bytes ?? 0,
      failed_count: row.failed_count ?? 0,
      skipped_count: row.skipped_count ?? 0,
      done_today_count: row.done_today_count ?? 0,
    };
  }

  private getLatestJourneyMap(
    latest: JourneyListItemDto | undefined,
    cameraId?: number,
  ): DashboardJourneyMapDto | null {
    if (!latest) return null;
    try {
      const detail = this.archive.getDayDetail(latest.day, { cameraId });
      const journey = detail.journeys.find((j) => j.index === latest.index) ?? detail.journeys[0];
      if (!journey || journey.points.length === 0) return null;
      const keySet = new Set(journey.capture_keys);
      const anomalies = detail.captures
        .filter((c) => {
          if (keySet.has(c.key_ts)) return true;
          const capEnd = c.key_ts + Math.max(c.duration_s, 1);
          return c.key_ts <= journey.end_ts + 60 && capEnd >= journey.start_ts - 60;
        })
        .flatMap((c) => c.anomalies);
      const stops = detail.stops.filter(
        (s) => s.start_ts <= journey.end_ts + 300 && s.end_ts >= journey.start_ts - 300,
      );
      return { day: latest.day, journey, stops, anomalies };
    } catch {
      return null;
    }
  }

  private resolveLocalPlaceLabel(lat: number | null, lon: number | null): string | null {
    if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const locations = this.settings.get().LOCATIONS;
    for (const loc of locations) {
      if (haversineMeters(lat, lon, loc.lat, loc.lon) <= Math.max(loc.radius_m, 120)) {
        return loc.name;
      }
    }
    const row = this.db.sqlite
      .prepare(
        `SELECT label
         FROM geocode_cache
         WHERE ABS(lat_key - ?) <= 0.002 AND ABS(lon_key - ?) <= 0.002
         ORDER BY ((lat_key - ?) * (lat_key - ?) + (lon_key - ?) * (lon_key - ?)) ASC
         LIMIT 1`,
      )
      .get(lat, lon, lat, lat, lon, lon) as { label: string } | undefined;
    return row?.label ?? null;
  }

  private mergeIncident(buckets: Map<string, IncidentCandidate>, next: IncidentCandidate): void {
    const key = `${next.day}:${Math.floor(next.ts / 5)}`;
    const prev = buckets.get(key);
    if (!prev) {
      buckets.set(key, next);
      return;
    }
    const preferClip = next.slot === 'front' && prev.slot !== 'front';
    const preferMeta = next.hasAnomaly && (!prev.hasAnomaly || preferClip);
    const clipSrc = preferClip ? next : prev;
    const metaSrc = preferMeta ? next : prev;
    buckets.set(key, {
      ...prev,
      clip_id: clipSrc.clip_id,
      basename: clipSrc.basename,
      slot: clipSrc.slot,
      ts: Math.max(prev.ts, next.ts),
      kind: metaSrc.kind,
      peak_g: metaSrc.peak_g,
      speed_mps: metaSrc.speed_mps,
      place_label: next.place_label ?? prev.place_label,
      is_ro: prev.is_ro || next.is_ro,
      locked: prev.locked || next.locked,
      hasAnomaly: prev.hasAnomaly || next.hasAnomaly,
    });
  }

  private queryAnomalyRows(cameraId?: number): AnomalyRow[] {
    const where = cameraId ? 'WHERE c.camera_id = ?' : '';
    const params: unknown[] = cameraId ? [cameraId] : [];
    return this.db.sqlite
      .prepare(
        `SELECT
          a.clip_id,
          ${SQL_CLIP_DAY_EXPR} AS day,
          a.ts,
          a.kind,
          a.peak_g,
          a.speed_mps,
          a.lat,
          a.lon,
          c.basename,
          c.path,
          c.camera,
          c.event_type,
          c.event_kind,
          c.locked
         FROM clip_anomalies a
         JOIN clip_index c ON c.id = a.clip_id
         ${where}
         ORDER BY a.ts DESC
         LIMIT 12`,
      )
      .all(...params) as AnomalyRow[];
  }

  private queryProtectedClipRows(cameraId?: number): ProtectedClipRow[] {
    const where = cameraId
      ? "WHERE (event_kind = 'ro' OR event_type = 'ro' OR locked = 1) AND camera_id = ?"
      : "WHERE (event_kind = 'ro' OR event_type = 'ro' OR locked = 1)";
    const params: unknown[] = cameraId ? [cameraId] : [];
    return this.db.sqlite
      .prepare(
        `SELECT
          id,
          ${SQL_DAY_EXPR} AS day,
          timestamp,
          basename,
          path,
          camera,
          event_type,
          event_kind,
          locked
         FROM clip_index
         ${where}
         ORDER BY timestamp DESC
         LIMIT 24`,
      )
      .all(...params) as ProtectedClipRow[];
  }

  private getRecentIncidents(cameraId?: number): DashboardIncidentItemDto[] {
    const buckets = new Map<string, IncidentCandidate>();
    for (const row of this.queryAnomalyRows(cameraId)) {
      this.mergeIncident(buckets, {
        clip_id: row.clip_id,
        day: row.day,
        ts: row.ts,
        kind: row.kind,
        is_ro: row.event_kind === 'ro' || row.event_type === 'ro' || isRoSource(row.path),
        locked: Boolean(row.locked),
        peak_g: row.peak_g,
        speed_mps: row.speed_mps,
        basename: row.basename,
        place_label: this.resolveLocalPlaceLabel(row.lat, row.lon),
        slot: pairSlotOf(row.camera),
        hasAnomaly: true,
      });
    }
    for (const row of this.queryProtectedClipRows(cameraId)) {
      const isRo = row.event_kind === 'ro' || row.event_type === 'ro' || isRoSource(row.path);
      this.mergeIncident(buckets, {
        clip_id: row.id,
        day: row.day,
        ts: row.timestamp,
        kind: isRo ? 'ro' : 'locked',
        is_ro: isRo,
        locked: Boolean(row.locked),
        peak_g: null,
        speed_mps: null,
        basename: row.basename,
        place_label: null,
        slot: pairSlotOf(row.camera),
        hasAnomaly: false,
      });
    }
    return [...buckets.values()]
      .sort((a, b) => b.ts - a.ts)
      .slice(0, 5)
      .map(({ slot: _slot, hasAnomaly: _hasAnomaly, ...dto }) => dto);
  }

  private getLogsSummary(): DashboardLogsSummaryDto {
    const cutoff = Date.now() / 1000 - 86400;
    const counts = this.db.sqlite
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN levelno >= 30 AND levelno < 40 THEN 1 ELSE 0 END), 0) AS warn_count_24h,
          COALESCE(SUM(CASE WHEN levelno >= 40 THEN 1 ELSE 0 END), 0) AS error_count_24h
         FROM app_log
         WHERE ts >= ?`,
      )
      .get(cutoff) as { warn_count_24h: number; error_count_24h: number };
    const latestError =
      (this.db.sqlite
        .prepare(
          `SELECT id, ts, levelno, level, logger, message, exc_text
           FROM app_log
           WHERE levelno >= 40
           ORDER BY ts DESC, id DESC
           LIMIT 1`,
        )
        .get() as LogEntryDto | undefined) ?? null;
    return {
      warn_count_24h: counts.warn_count_24h ?? 0,
      error_count_24h: counts.error_count_24h ?? 0,
      latest_error: latestError,
    };
  }
}
