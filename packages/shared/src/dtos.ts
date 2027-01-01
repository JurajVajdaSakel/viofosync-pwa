import type { LocationPlace, SyncScope } from './settings.js';
import type { LogEntryDto } from './events.js';

export interface AuthMeDto {
  user: string;
  version: string;
  password_required: boolean;
}

export interface LoginResponseDto {
  ok: boolean;
  csrf: string;
}

export interface SetupStatusDto {
  unconfigured: boolean;
  theme: 'system' | 'light' | 'dark';
  instance_name: string;
  geocode_enabled?: boolean;
}

export interface SettingsResponseDto {
  editable: Record<string, unknown>;
  readonly: {
    PUID: string;
    PGID: string;
    TZ: string;
    RECORDINGS: string;
    CONFIG_FILE: string;
  };
  restart_required_keys: string[];
  applied_keys?: string[];
  schema?: Record<string, string>;
}

export interface CameraVehicleDto {
  id: number;
  name: string;
  plate: string | null;
  color: string;
  address_primary: string | null;
  address_fallback: string | null;
  primary_scope: SyncScope;
  alternative_scope: SyncScope;
  primary_gps_triage: boolean;
  alternative_gps_triage: boolean;
  retention_max_days: number;
  retention_quota_gb: number;
  delete_after_download: boolean;
  delete_ro_after_download: boolean;
  is_default: boolean;
}

export interface CameraInfoDto {
  firmware: string | null;
  firmware_parts: { version: string; date: string | null; extra: string[] } | null;
  free_space_bytes: number | null;
  sd_used_bytes?: number | null;
  sd_total_bytes?: number | null;
  sd_nominal_bytes?: number | null;
  sd_used_sampled_at?: number | null;
  ssd_free_space_bytes?: number | null;
  voltage_v?: number | null;
  acc_connected?: boolean | null;
  recording_elapsed_s?: number | null;
  card_status: number | null;
  card_status_label: string | null;
  sensors: {
    front: string | null;
    rear: string | null;
    interior: string | null;
    tele: string | null;
    total: string | null;
  } | null;
  camera_tag: string | null;
  model: string;
}

export interface CameraCatalogItemDto {
  cmd: number;
  key: string;
  description: string | null;
  options: Array<{ index: number; value: string }>;
  current: number | null;
  current_label: string | null;
  supported: boolean;
  unsupported_reason: string | null;
}

export interface CameraCatalogDto {
  model: string;
  camera_tag: string | null;
  recording: number | null;
  settings: CameraCatalogItemDto[];
}

export interface CameraGpsDto {
  supported: boolean;
  fix?: boolean;
  lat?: number | null;
  lon?: number | null;
  sign_inferred?: boolean;
  sign_reference?: boolean;
  timestamp?: number | null;
  altitude_m?: number | null;
  speed?: number | null;
  satellites?: Array<{ num: number; snr: number }>;
  tracked?: number;
  in_view?: number;
}

export interface CameraGeofenceZoneDto {
  zone: number;
  enabled: boolean;
  configured: boolean;
  lat: number | null;
  lon: number | null;
  radius_m: number | null;
}

export interface CameraGeofenceDto {
  supported: boolean;
  zones: CameraGeofenceZoneDto[];
}

export interface QueueItemDto {
  id: number;
  filename: string;
  source_dir: string;
  remote_size: number | null;
  recorded_at: number | null;
  camera: string | null;
  event_type: string | null;
  state: string;
  priority: number;
  attempts: number;
  last_error: string | null;
  enqueued_at: number;
  manual: boolean;
  requested_at: number | null;
  skip_reason: string | null;
  locked: boolean;
  remote_complete: number | null;
  is_ro: boolean;
  camera_id?: number | null;
  held?: boolean;
  stranded?: boolean;
}

export const QUEUE_STATE_FILTERS = [
  'actionable',
  'downloading',
  'pending',
  'failed',
  'skipped',
  'completed',
  'all',
] as const;

export type QueueStateFilter = (typeof QUEUE_STATE_FILTERS)[number];

export const QUEUE_SORT_MODES = ['order', 'newest', 'largest'] as const;

export type QueueSortMode = (typeof QUEUE_SORT_MODES)[number];

export interface QueueDaySummaryDto {
  day: string;
  total: number;
  downloading: number;
  pending: number;
  held: number;
  done: number;
  failed: number;
  skipped: number;
  gone: number;
  total_bytes: number;
  pending_bytes: number;
}

export interface QueueSummaryDto {
  total: number;
  actionable: number;
  downloading: number;
  pending: number;
  pending_bytes: number;
  held: number;
  failed: number;
  skipped: number;
  done: number;
  done_today: number;
  gone: number;
  completed: number;
  active_item: QueueItemDto | null;
}

export interface ScopePreviewDto {
  scope: SyncScope;
  would_download: number;
  would_hold: number;
  would_strand: number;
}

export type QueueDeleteCameraRefusalCode =
  | 'locked'
  | 'ro_protected'
  | 'not_downloaded'
  | 'size_mismatch'
  | 'already_gone'
  | 'no_camera'
  | 'camera_refused'
  | 'camera_unreachable'
  | 'error';

export interface QueueDeleteCameraRequestDto {
  filenames: string[];
  allow_unverified?: boolean;
  force?: boolean;
}

export interface QueueDeleteCameraRefusalDto {
  filename: string;
  reason: string;
  code: QueueDeleteCameraRefusalCode;
}

export interface QueueDeleteCameraResultDto {
  ok: true;
  deleted: number;
  deleted_verified: number;
  deleted_unverified: number;
  aborted_active: boolean;
  refused: QueueDeleteCameraRefusalDto[];
}

export interface StorageUsageDto {
  mode: 'quota' | 'filesystem';
  used_bytes: number;
  total_bytes: number;
  used_pct: number | null;
  threshold_pct: number | null;
  max_days: number | null;
}

export interface ArchiveSummaryDto {
  clip_count: number;
  total_bytes: number;
  day_count: number;
  anomaly_count: number;
  latest_day: string | null;
}

export interface LogsResponseDto {
  entries: LogEntryDto[];
}

export interface MqttStatusDto {
  state: string;
  detail: string | null;
  last_published_at: number | null;
}

export interface ProbeResultDto {
  ok: boolean;
  latency_ms?: number;
  novatek_ok?: boolean;
  error?: string;
}

export interface ViewfinderStatusDto {
  available: boolean;
  ffmpeg_available: boolean;
  host: string | null;
  rtsp_path: string;
  discovered: boolean;
  video_source_cmd: number | null;
  video_source_current: number | null;
  video_source_options: Array<{ index: number; value: string }>;
}

export interface CameraHdrScheduleDto {
  supported: boolean;
  start: string | null;
  end: string | null;
}

export interface CameraWatermarksDto {
  supported: boolean;
  plate_supported: boolean;
  custom_supported: boolean;
  plate: string | null;
  custom: string | null;
}

export interface ClockSyncResultDto {
  ok: boolean;
  date: string;
  time: string;
  date_status: string | null;
  time_status: string | null;
}

export interface CameraPowerOffResultDto {
  ok: boolean;
  auto_power_off_armed: boolean;
  recording_stopped: boolean;
  wifi_disabled: boolean;
  message: string;
}

export type { LocationPlace };
