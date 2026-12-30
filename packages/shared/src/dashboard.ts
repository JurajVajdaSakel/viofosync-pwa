import type {
  AnomalyKind,
  ArchiveJourneyDto,
  ArchiveStopDto,
  ClipAnomalyDto,
  JourneyListItemDto,
} from './archive.js';
import type { ArchiveSummaryDto, MqttStatusDto, StorageUsageDto } from './dtos.js';
import type { LogEntryDto, SyncStatusPayload } from './events.js';
import type { ExportJobDto } from './exports.js';
import type { DistanceUnits } from './settings.js';

export interface DashboardQueueSummaryDto {
  pending_count: number;
  pending_bytes: number;
  failed_count: number;
  skipped_count: number;
  done_today_count: number;
}

export interface DashboardIncidentItemDto {
  clip_id: number;
  day: string;
  ts: number;
  kind: 'ro' | 'locked' | AnomalyKind;
  is_ro: boolean;
  locked: boolean;
  peak_g: number | null;
  speed_mps: number | null;
  basename: string;
  place_label: string | null;
}

export interface DashboardJourneyMapDto {
  day: string;
  journey: ArchiveJourneyDto;
  stops: ArchiveStopDto[];
  anomalies: ClipAnomalyDto[];
}

export interface DashboardLogsSummaryDto {
  warn_count_24h: number;
  error_count_24h: number;
  latest_error: LogEntryDto | null;
}

export interface DashboardDto {
  generated_at: number;
  camera_id: number | null;
  distance_units: DistanceUnits;
  sync: SyncStatusPayload;
  queue: DashboardQueueSummaryDto;
  storage: StorageUsageDto;
  archive: ArchiveSummaryDto;
  recent_journeys: JourneyListItemDto[];
  latest_journey_map: DashboardJourneyMapDto | null;
  recent_incidents: DashboardIncidentItemDto[];
  recent_exports: ExportJobDto[];
  mqtt: MqttStatusDto;
  mqtt_enabled: boolean;
  logs: DashboardLogsSummaryDto;
}
