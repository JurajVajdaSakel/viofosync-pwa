export interface SyncErrorPayload {
  kind: string | null;
  message: string;
  at: number;
}

export interface SyncStatusPayload {
  running: boolean;
  state: string;
  phase: string | null;
  source: 'primary' | 'alternative' | null;
  dashcam_online: boolean | null;
  dashcam_address: string | null;
  camera_voltage_v?: number | null;
  camera_acc_connected?: boolean | null;
  camera_ssd_free_bytes?: number | null;
  last_cycle_at: number | null;
  next_cycle_at: number | null;
  pending_count: number;
  pending_bytes: number;
  active_file: string | null;
  error: SyncErrorPayload | null;
}

export interface ItemProgressPayload {
  filename: string;
  bytes_done: number;
  total_bytes: number;
  speed_bps: number;
  eta_s: number | null;
}

export interface ExportProgressPayload {
  job_id: number;
  progress: number;
  state: string;
  phase?: string | null;
}

export interface LogEntryDto {
  id: number;
  ts: number;
  levelno: number;
  level: string;
  logger: string;
  message: string;
  exc_text: string | null;
}

export type WsEvent =
  | { type: 'snapshot'; data: SyncStatusPayload }
  | { type: 'sync_status'; data: SyncStatusPayload }
  | { type: 'sync_error'; data: SyncErrorPayload | null }
  | { type: 'item_progress'; data: ItemProgressPayload }
  | { type: 'queue_changed'; data: { pending_count: number; pending_bytes: number } }
  | { type: 'archive_changed'; data: { clip_count: number } }
  | { type: 'export_progress'; data: ExportProgressPayload }
  | { type: 'export_changed'; data: { job_id: number; state: string } }
  | { type: 'log_entry'; data: LogEntryDto };
