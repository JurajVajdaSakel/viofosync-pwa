import { z } from 'zod';
import { SYNC_SCOPES } from './settings.js';

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const SaveCameraVehicleSchema = z.object({
  name: z.string().trim().min(1).max(60),
  plate: z.string().trim().max(24).nullable().optional(),
  color: z.string().regex(COLOR_RE, 'color must be #RRGGBB').default('#3b82f6'),
  address_primary: z.string().trim().max(120).nullable().optional(),
  address_fallback: z.string().trim().max(120).nullable().optional(),
  primary_scope: z.enum(SYNC_SCOPES).default('everything'),
  alternative_scope: z.enum(SYNC_SCOPES).default('everything'),
  primary_gps_triage: z.boolean().default(false),
  alternative_gps_triage: z.boolean().default(false),
  retention_max_days: z.number().int().min(0).max(3650).default(0),
  retention_quota_gb: z.number().int().min(0).max(1_048_576).default(0),
  delete_after_download: z.boolean().default(false),
  delete_ro_after_download: z.boolean().default(false),
  is_default: z.boolean().optional(),
});

export type SaveCameraVehicleInput = z.infer<typeof SaveCameraVehicleSchema>;

export interface ShareLinkDto {
  id: number;
  export_job_id: number;
  expires_at: number;
  max_downloads: number | null;
  downloads: number;
  created_at: number;
  expired: boolean;
}

export interface CreatedShareLinkDto extends ShareLinkDto {
  token: string;
  url: string;
}

export interface PublicShareInfoDto {
  title: string;
  preset: string;
  ext: string;
  mime: string;
  output_bytes: number | null;
  expires_at: number;
  max_downloads: number | null;
  downloads: number;
}
