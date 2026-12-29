import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { CameraVehicleDto, SyncScope } from '@viofosync/shared';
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

@Injectable()
export class CamerasService implements OnModuleInit {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    this.ensureDefaultVehicle(this.settings.get());
    this.settings.subscribe((keys, snap) => {
      const relevant = [
        'INSTANCE_NAME',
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
      ];
      if (relevant.some((k) => keys.has(k))) {
        this.syncDefaultVehicle(snap);
      }
    });
  }

  private ensureDefaultVehicle(snap: SettingsSnapshot): void {
    const count = this.db.sqlite.prepare('SELECT COUNT(*) AS n FROM cameras').get() as { n: number };
    if (count.n > 0) return;
    const label = snap.INSTANCE_NAME && snap.INSTANCE_NAME.toLowerCase() !== 'viofosync'
      ? snap.INSTANCE_NAME
      : 'Primary Vehicle';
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
    const label = snap.INSTANCE_NAME && snap.INSTANCE_NAME.toLowerCase() !== 'viofosync'
      ? snap.INSTANCE_NAME
      : 'Primary Vehicle';
    this.db.sqlite
      .prepare(
        `UPDATE cameras SET
          name = ?,
          address_primary = ?,
          address_fallback = ?,
          primary_scope = ?,
          alternative_scope = ?,
          primary_gps_triage = ?,
          alternative_gps_triage = ?,
          retention_max_days = ?,
          retention_quota_gb = ?,
          delete_after_download = ?,
          delete_ro_after_download = ?
         WHERE is_default = 1`,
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

  list(): CameraVehicleDto[] {
    const rows = this.db.sqlite
      .prepare('SELECT * FROM cameras ORDER BY is_default DESC, id ASC')
      .all() as CameraRow[];
    return rows.map((r) => ({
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
    }));
  }
}
