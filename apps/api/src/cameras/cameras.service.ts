import { BadRequestException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { SaveCameraVehicleSchema, type CameraVehicleDto, type SyncScope } from '@viofosync/shared';
import { SettingsService, type SettingsSnapshot } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';

interface CameraRow {
  id: number;
  name: string;
  plate: string | null;
  color: string;
  address_primary: string | null;
  address_fallback: string | null;
  primary_scope: SyncScope;
  alternative_scope: SyncScope;
  primary_gps_triage: number;
  alternative_gps_triage: number;
  retention_max_days: number;
  retention_quota_gb: number;
  delete_after_download: number;
  delete_ro_after_download: number;
  is_default: number;
}

const SYNCED_KEYS = new Set([
  'ADDRESS',
  'ADDRESS_FALLBACK',
  'PRIMARY_SCOPE',
  'ALTERNATIVE_SCOPE',
  'PRIMARY_GPS_TRIAGE',
  'ALTERNATIVE_GPS_TRIAGE',
  'RETENTION_MAX_DAYS',
  'RECORDINGS_QUOTA_GB',
  'DELETE_AFTER_DOWNLOAD',
  'DELETE_RO_AFTER_DOWNLOAD',
]);

function rowToDto(r: CameraRow): CameraVehicleDto {
  return {
    id: r.id,
    name: r.name,
    plate: r.plate,
    color: r.color,
    address_primary: r.address_primary,
    address_fallback: r.address_fallback,
    primary_scope: r.primary_scope,
    alternative_scope: r.alternative_scope,
    primary_gps_triage: Boolean(r.primary_gps_triage),
    alternative_gps_triage: Boolean(r.alternative_gps_triage),
    retention_max_days: r.retention_max_days,
    retention_quota_gb: r.retention_quota_gb,
    delete_after_download: Boolean(r.delete_after_download),
    delete_ro_after_download: Boolean(r.delete_ro_after_download),
    is_default: Boolean(r.is_default),
  };
}

function parseVehicleInput(raw: unknown) {
  const parsed = SaveCameraVehicleSchema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestException(parsed.error.issues[0]?.message ?? 'invalid vehicle payload');
  }
  return parsed.data;
}

@Injectable()
export class CamerasService implements OnModuleInit {
  private activating = false;

  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    this.ensureDefaultVehicle(this.settings.get());
    this.settings.subscribe((keys, snap) => {
      if (this.activating) return;
      if ([...keys].some((k) => SYNCED_KEYS.has(k))) this.syncDefaultVehicle(snap);
    });
  }

  private ensureDefaultVehicle(snap: SettingsSnapshot): void {
    const count = this.db.sqlite.prepare('SELECT COUNT(*) AS n FROM cameras').get() as { n: number };
    if (count.n > 0) return;
    const label = snap.INSTANCE_NAME && snap.INSTANCE_NAME.toLowerCase() !== 'viofosync' ? snap.INSTANCE_NAME : 'Primary Vehicle';
    this.db.sqlite
      .prepare(
        `INSERT INTO cameras (
          name, plate, color, address_primary, address_fallback,
          primary_scope, alternative_scope, primary_gps_triage, alternative_gps_triage,
          retention_max_days, retention_quota_gb, delete_after_download, delete_ro_after_download, is_default
        ) VALUES (?, NULL, '#3b82f6', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        label,
        snap.ADDRESS,
        snap.ADDRESS_FALLBACK,
        snap.PRIMARY_SCOPE,
        snap.ALTERNATIVE_SCOPE,
        snap.PRIMARY_GPS_TRIAGE ? 1 : 0,
        snap.ALTERNATIVE_GPS_TRIAGE ? 1 : 0,
        snap.RETENTION_MAX_DAYS,
        snap.RECORDINGS_QUOTA_GB,
        snap.DELETE_AFTER_DOWNLOAD ? 1 : 0,
        snap.DELETE_RO_AFTER_DOWNLOAD ? 1 : 0,
      );
  }

  private syncDefaultVehicle(snap: SettingsSnapshot): void {
    this.db.sqlite
      .prepare(
        `UPDATE cameras SET
          address_primary = ?, address_fallback = ?,
          primary_scope = ?, alternative_scope = ?,
          primary_gps_triage = ?, alternative_gps_triage = ?,
          retention_max_days = ?, retention_quota_gb = ?,
          delete_after_download = ?, delete_ro_after_download = ?
         WHERE is_default = 1`,
      )
      .run(
        snap.ADDRESS,
        snap.ADDRESS_FALLBACK,
        snap.PRIMARY_SCOPE,
        snap.ALTERNATIVE_SCOPE,
        snap.PRIMARY_GPS_TRIAGE ? 1 : 0,
        snap.ALTERNATIVE_GPS_TRIAGE ? 1 : 0,
        snap.RETENTION_MAX_DAYS,
        snap.RECORDINGS_QUOTA_GB,
        snap.DELETE_AFTER_DOWNLOAD ? 1 : 0,
        snap.DELETE_RO_AFTER_DOWNLOAD ? 1 : 0,
      );
  }

  list(): CameraVehicleDto[] {
    const rows = this.db.sqlite.prepare('SELECT * FROM cameras ORDER BY is_default DESC, id ASC').all() as CameraRow[];
    return rows.map(rowToDto);
  }

  getById(id: number): CameraVehicleDto {
    const row = this.db.sqlite.prepare('SELECT * FROM cameras WHERE id = ?').get(id) as CameraRow | undefined;
    if (!row) throw new NotFoundException('vehicle not found');
    return rowToDto(row);
  }

  getDefaultId(): number | null {
    const row = this.db.sqlite.prepare('SELECT id FROM cameras WHERE is_default = 1 ORDER BY id ASC LIMIT 1').get() as { id: number } | undefined;
    return row?.id ?? null;
  }

  create(raw: unknown): CameraVehicleDto {
    const v = parseVehicleInput(raw);
    const res = this.db.sqlite
      .prepare(
        `INSERT INTO cameras (
          name, plate, color, address_primary, address_fallback,
          primary_scope, alternative_scope, primary_gps_triage, alternative_gps_triage,
          retention_max_days, retention_quota_gb, delete_after_download, delete_ro_after_download, is_default
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      )
      .run(
        v.name,
        v.plate ?? null,
        v.color,
        v.address_primary || null,
        v.address_fallback || null,
        v.primary_scope,
        v.alternative_scope,
        v.primary_gps_triage ? 1 : 0,
        v.alternative_gps_triage ? 1 : 0,
        v.retention_max_days,
        v.retention_quota_gb,
        v.delete_after_download ? 1 : 0,
        v.delete_ro_after_download ? 1 : 0,
      );
    const id = Number(res.lastInsertRowid);
    return v.is_default ? this.activate(id) : this.getById(id);
  }

  update(id: number, raw: unknown): CameraVehicleDto {
    const existing = this.getById(id);
    const merged = { ...existing, ...(raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}) };
    const v = parseVehicleInput(merged);
    this.db.sqlite
      .prepare(
        `UPDATE cameras SET
          name = ?, plate = ?, color = ?, address_primary = ?, address_fallback = ?,
          primary_scope = ?, alternative_scope = ?, primary_gps_triage = ?, alternative_gps_triage = ?,
          retention_max_days = ?, retention_quota_gb = ?, delete_after_download = ?, delete_ro_after_download = ?
         WHERE id = ?`,
      )
      .run(
        v.name,
        v.plate ?? null,
        v.color,
        v.address_primary || null,
        v.address_fallback || null,
        v.primary_scope,
        v.alternative_scope,
        v.primary_gps_triage ? 1 : 0,
        v.alternative_gps_triage ? 1 : 0,
        v.retention_max_days,
        v.retention_quota_gb,
        v.delete_after_download ? 1 : 0,
        v.delete_ro_after_download ? 1 : 0,
        id,
      );
    return existing.is_default || v.is_default ? this.activate(id) : this.getById(id);
  }

  activate(id: number): CameraVehicleDto {
    const target = this.getById(id);
    const tx = this.db.sqlite.transaction(() => {
      this.db.sqlite.prepare('UPDATE cameras SET is_default = 0').run();
      this.db.sqlite.prepare('UPDATE cameras SET is_default = 1 WHERE id = ?').run(id);
    });
    tx();
    this.activating = true;
    try {
      this.settings.update(
        {
          ADDRESS: target.address_primary,
          ADDRESS_FALLBACK: target.address_fallback,
          PRIMARY_SCOPE: target.primary_scope,
          ALTERNATIVE_SCOPE: target.alternative_scope,
          PRIMARY_GPS_TRIAGE: target.primary_gps_triage,
          ALTERNATIVE_GPS_TRIAGE: target.alternative_gps_triage,
          RETENTION_MAX_DAYS: target.retention_max_days,
          RECORDINGS_QUOTA_GB: target.retention_quota_gb,
          DELETE_AFTER_DOWNLOAD: target.delete_after_download,
          DELETE_RO_AFTER_DOWNLOAD: target.delete_ro_after_download,
        },
        'vehicles',
      );
    } finally {
      this.activating = false;
    }
    return this.getById(id);
  }

  remove(id: number): { deleted: boolean } {
    const target = this.getById(id);
    const total = (this.db.sqlite.prepare('SELECT COUNT(*) AS n FROM cameras').get() as { n: number }).n;
    if (total <= 1) throw new BadRequestException('cannot delete the last vehicle profile');
    if (target.is_default) throw new BadRequestException('activate another vehicle before deleting the default vehicle');
    this.db.sqlite.prepare('UPDATE clip_index SET camera_id = NULL WHERE camera_id = ?').run(id);
    this.db.sqlite.prepare('UPDATE download_queue SET camera_id = NULL WHERE camera_id = ?').run(id);
    const res = this.db.sqlite.prepare('DELETE FROM cameras WHERE id = ?').run(id);
    return { deleted: res.changes > 0 };
  }
}
