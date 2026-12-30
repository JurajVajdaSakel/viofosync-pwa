import { z } from 'zod';
import type { EditorProjectAst, ExportPresetId } from './editor.js';
import type { ExportEncoderPref } from './settings.js';

export type ExportJobState = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled';

export interface ExportPresetSpecDto {
  id: ExportPresetId;
  label: string;
  description: string;
  ext: 'mp4' | 'webm' | 'webp' | 'gif' | 'png' | 'zip';
  mime: string;
  target_bytes?: number;
}

export const EXPORT_PRESETS: readonly ExportPresetSpecDto[] = [
  {
    id: 'mp4_h264',
    label: 'MP4 H.264',
    description: 'Universal compatibility for browsers, phones, and insurers.',
    ext: 'mp4',
    mime: 'video/mp4',
  },
  {
    id: 'mp4_hevc_4k',
    label: '4K MP4 HEVC',
    description: 'Hardware-accelerated H.265 archive (~45% smaller).',
    ext: 'mp4',
    mime: 'video/mp4',
  },
  {
    id: 'webm_av1',
    label: 'WebM AV1 / VP9',
    description: 'High-efficiency open web sharing format.',
    ext: 'webm',
    mime: 'video/webm',
  },
  {
    id: 'social_25mb',
    label: 'Social <25 MB',
    description: 'Auto-calculates bitrate and resolution to fit Discord/Email.',
    ext: 'mp4',
    mime: 'video/mp4',
    target_bytes: 25 * 1024 * 1024,
  },
  {
    id: 'social_50mb',
    label: 'Social <50 MB',
    description: 'Higher-quality size-targeted shareable MP4.',
    ext: 'mp4',
    mime: 'video/mp4',
    target_bytes: 50 * 1024 * 1024,
  },
  {
    id: 'loop_webp',
    label: 'Animated WebP',
    description: 'Crisp short looping incident clip.',
    ext: 'webp',
    mime: 'image/webp',
  },
  {
    id: 'loop_gif',
    label: 'Animated GIF',
    description: 'Two-pass palette GIF loop for universal preview.',
    ext: 'gif',
    mime: 'image/gif',
  },
  {
    id: 'snapshot_3ch_png',
    label: '3CH PNG Plate',
    description: 'Synchronized full-res stitched multi-angle evidence still.',
    ext: 'png',
    mime: 'image/png',
  },
  {
    id: 'evidence_zip',
    label: 'Evidence ZIP',
    description: 'MP4 + GPX + SRT telemetry + GeoJSON/CSV + SHA256SUMS.txt.',
    ext: 'zip',
    mime: 'application/zip',
  },
];

export function getExportPresetSpec(id: ExportPresetId | string | null | undefined): ExportPresetSpecDto {
  return EXPORT_PRESETS.find((p) => p.id === id) ?? EXPORT_PRESETS[0];
}

export interface DetectedEncodersDto {
  ffmpeg_available: boolean;
  ffprobe_available: boolean;
  encoders: string[];
  has_drawtext: boolean;
  has_ass?: boolean;
  preferred_h264: string;
  preferred_hevc: string;
  preferred_webm: string;
}

export interface ExportJobDto {
  id: number;
  type: string;
  preset: ExportPresetId;
  title: string | null;
  project_id: number | null;
  encoder: string | null;
  clip_ids: number[];
  state: ExportJobState;
  progress: number;
  output_path: string | null;
  output_bytes: number | null;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  clip_start: number | null;
  clip_end: number | null;
}

export interface CreateExportJobInput {
  preset: ExportPresetId;
  title?: string;
  project_id?: number | null;
  day?: string;
  in_ts?: number;
  out_ts?: number;
  project?: EditorProjectAst;
  clip_ids?: number[];
  type?: string;
  clip_start?: number;
  clip_end?: number;
  encoder_pref?: ExportEncoderPref;
}

const ExportPresetIdSchema = z.enum([
  'mp4_h264',
  'mp4_hevc_4k',
  'webm_av1',
  'social_25mb',
  'social_50mb',
  'loop_webp',
  'loop_gif',
  'snapshot_3ch_png',
  'evidence_zip',
]);

export const CreateExportJobSchema = z.object({
  preset: ExportPresetIdSchema.default('mp4_h264'),
  title: z.string().trim().min(1).max(160).optional(),
  project_id: z.number().int().positive().nullable().optional(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  in_ts: z.number().finite().optional(),
  out_ts: z.number().finite().optional(),
  project: z.unknown().optional(),
  clip_ids: z.array(z.number().int().positive()).optional(),
  type: z.string().min(1).max(64).optional(),
  clip_start: z.number().finite().optional(),
  clip_end: z.number().finite().optional(),
  encoder_pref: z.enum(['auto', 'software', 'videotoolbox', 'nvenc', 'qsv', 'vaapi']).optional(),
});
