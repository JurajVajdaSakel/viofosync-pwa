import { z } from 'zod';
import type { PipPosition } from './settings.js';

export type CollageLayoutId =
  | 'hero_split'
  | 'cinema_asymmetric'
  | 'quad_map'
  | 'dual_pip'
  | 'vertical_9_16';

export type ExportPresetId =
  | 'mp4_h264'
  | 'mp4_hevc_4k'
  | 'webm_av1'
  | 'social_25mb'
  | 'social_50mb'
  | 'loop_webp'
  | 'loop_gif'
  | 'snapshot_3ch_png'
  | 'evidence_zip';

export interface BlurBox {
  id: string;
  channel: string;
  /** Normalized 0..1 coordinates relative to channel frame. */
  x: number;
  y: number;
  w: number;
  h: number;
  startTs: number;
  endTs: number;
  strength: number;
}

export interface TimelineSegment {
  id: string;
  startTs: number;
  endTs: number;
  layout: CollageLayoutId;
  mainChannel: string;
  pipChannel?: string | null;
  pipPosition?: PipPosition;
  pipScale?: number;
  pipOpacity?: number;
  muted?: boolean;
}

export interface HudBurnInOptions {
  enabled: boolean;
  showSpeed: boolean;
  showTimestamp: boolean;
  showCoords: boolean;
  showMiniTrace: boolean;
  units: 'km' | 'miles';
}

export interface EditorProjectAst {
  version: 1;
  segments: TimelineSegment[];
  blurBoxes: BlurBox[];
  hud: HudBurnInOptions;
  defaultPreset: ExportPresetId;
}

export interface EditorProjectDto {
  id: number;
  camera_id: number | null;
  title: string;
  date: string | null;
  journey_idx: number | null;
  in_ts: number;
  out_ts: number;
  project: EditorProjectAst;
  updated_at: number;
}

export interface SaveEditorProjectInput {
  camera_id?: number | null;
  title: string;
  date?: string | null;
  journey_idx?: number | null;
  in_ts: number;
  out_ts: number;
  project: EditorProjectAst;
}

export const COLLAGE_LAYOUT_IDS: readonly CollageLayoutId[] = [
  'hero_split',
  'cinema_asymmetric',
  'quad_map',
  'dual_pip',
  'vertical_9_16',
];

const CollageLayoutSchema = z.enum([
  'hero_split',
  'cinema_asymmetric',
  'quad_map',
  'dual_pip',
  'vertical_9_16',
]);

const ExportPresetSchema = z.enum([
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

const PipPositionSchema = z.enum(['top_right', 'top_left', 'bottom_right', 'bottom_left']);

const BlurBoxSchema = z
  .object({
    id: z.string().min(1).max(64),
    channel: z.string().min(1).max(32),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().positive().max(1),
    h: z.number().positive().max(1),
    startTs: z.number().finite(),
    endTs: z.number().finite(),
    strength: z.number().min(1).max(60),
  })
  .refine((b) => b.endTs > b.startTs, { message: 'blur box endTs must be > startTs' });

const TimelineSegmentSchema = z
  .object({
    id: z.string().min(1).max(64),
    startTs: z.number().finite(),
    endTs: z.number().finite(),
    layout: CollageLayoutSchema,
    mainChannel: z.string().min(1).max(32),
    pipChannel: z.string().min(1).max(32).nullable().optional(),
    pipPosition: PipPositionSchema.optional(),
    pipScale: z.number().min(0.18).max(0.42).optional(),
    pipOpacity: z.number().min(0.3).max(1).optional(),
    muted: z.boolean().optional(),
  })
  .refine((s) => s.endTs > s.startTs, { message: 'segment endTs must be > startTs' });

const HudBurnInSchema = z.object({
  enabled: z.boolean(),
  showSpeed: z.boolean(),
  showTimestamp: z.boolean(),
  showCoords: z.boolean(),
  showMiniTrace: z.boolean(),
  units: z.enum(['km', 'miles']),
});

const EditorProjectAstSchema = z.object({
  version: z.literal(1),
  segments: z.array(TimelineSegmentSchema).min(1),
  blurBoxes: z.array(BlurBoxSchema),
  hud: HudBurnInSchema,
  defaultPreset: ExportPresetSchema,
});

export const SaveEditorProjectSchema = z
  .object({
    camera_id: z.number().int().positive().nullable().optional(),
    title: z.string().trim().min(1).max(160),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    journey_idx: z.number().int().min(0).nullable().optional(),
    in_ts: z.number().finite(),
    out_ts: z.number().finite(),
    project: EditorProjectAstSchema,
  })
  .refine((p) => p.out_ts > p.in_ts, { message: 'out_ts must be greater than in_ts' });

let segCounter = 0;

function makeSegmentId(prefix = 'seg'): string {
  segCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${segCounter}`;
}

export function createDefaultProjectAst(
  startTs: number,
  endTs: number,
  mainChannel = 'front',
  pipChannel: string | null = 'rear',
): EditorProjectAst {
  const safeEnd = endTs > startTs ? endTs : startTs + 10;
  return {
    version: 1,
    segments: [
      {
        id: makeSegmentId(),
        startTs,
        endTs: safeEnd,
        layout: 'hero_split',
        mainChannel,
        pipChannel,
        pipPosition: 'top_right',
        pipScale: 0.26,
        pipOpacity: 1,
        muted: false,
      },
    ],
    blurBoxes: [],
    hud: {
      enabled: true,
      showSpeed: true,
      showTimestamp: true,
      showCoords: false,
      showMiniTrace: true,
      units: 'km',
    },
    defaultPreset: 'mp4_h264',
  };
}

export function clampTrimBounds(
  minTs: number,
  maxTs: number,
  inTs: number,
  outTs: number,
  segments: readonly TimelineSegment[],
  minSpanS = 2,
): { inTs: number; outTs: number; segments: TimelineSegment[] } {
  const safeMax = Math.max(minTs + minSpanS, maxTs);
  let nextIn = Math.max(minTs, Math.min(safeMax - minSpanS, inTs));
  let nextOut = Math.min(safeMax, Math.max(nextIn + minSpanS, outTs));
  if (nextOut - nextIn < minSpanS) {
    nextIn = Math.max(minTs, nextOut - minSpanS);
    nextOut = Math.min(safeMax, nextIn + minSpanS);
  }
  const clipped = segments
    .map((s) => ({
      ...s,
      startTs: Math.max(nextIn, Math.min(nextOut, s.startTs)),
      endTs: Math.max(nextIn, Math.min(nextOut, s.endTs)),
    }))
    .filter((s) => s.endTs > s.startTs);
  if (clipped.length === 0) {
    const template = segments[0];
    return {
      inTs: nextIn,
      outTs: nextOut,
      segments: [
        {
          id: template?.id ?? makeSegmentId(),
          startTs: nextIn,
          endTs: nextOut,
          layout: template?.layout ?? 'hero_split',
          mainChannel: template?.mainChannel ?? 'front',
          pipChannel: template?.pipChannel ?? null,
          pipPosition: template?.pipPosition ?? 'top_right',
          pipScale: template?.pipScale ?? 0.26,
          pipOpacity: template?.pipOpacity ?? 1,
          muted: template?.muted ?? false,
        },
      ],
    };
  }
  clipped[0].startTs = nextIn;
  clipped[clipped.length - 1].endTs = nextOut;
  return { inTs: nextIn, outTs: nextOut, segments: clipped };
}

export function splitSegmentAt(
  segments: readonly TimelineSegment[],
  splitTs: number,
  minSegLenS = 1,
): TimelineSegment[] {
  const out: TimelineSegment[] = [];
  for (const s of segments) {
    const canSplit = splitTs >= s.startTs + minSegLenS && splitTs <= s.endTs - minSegLenS;
    if (!canSplit) {
      out.push({ ...s });
      continue;
    }
    out.push({ ...s, endTs: splitTs });
    out.push({ ...s, id: makeSegmentId(), startTs: splitTs });
  }
  return out;
}

export function moveSegmentBoundary(
  segments: readonly TimelineSegment[],
  boundaryIndex: number,
  newTs: number,
  minSegLenS = 1,
): TimelineSegment[] {
  if (boundaryIndex < 0 || boundaryIndex >= segments.length - 1) {
    return segments.map((s) => ({ ...s }));
  }
  const left = segments[boundaryIndex];
  const right = segments[boundaryIndex + 1];
  const minPos = left.startTs + minSegLenS;
  const maxPos = right.endTs - minSegLenS;
  if (maxPos < minPos) return segments.map((s) => ({ ...s }));
  const clamped = Math.max(minPos, Math.min(maxPos, newTs));
  return segments.map((s, idx) => {
    if (idx === boundaryIndex) return { ...s, endTs: clamped };
    if (idx === boundaryIndex + 1) return { ...s, startTs: clamped };
    return { ...s };
  });
}

export function mergeSegmentWithPrevious(
  segments: readonly TimelineSegment[],
  segmentId: string,
): TimelineSegment[] {
  const idx = segments.findIndex((s) => s.id === segmentId);
  if (idx <= 0) return segments.map((s) => ({ ...s }));
  const next: TimelineSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    if (i === idx - 1) {
      next.push({ ...segments[i], endTs: segments[idx].endTs });
    } else if (i !== idx) {
      next.push({ ...segments[i] });
    }
  }
  return next;
}

export function updateSegmentPatch(
  segments: readonly TimelineSegment[],
  segmentId: string,
  patch: Partial<Omit<TimelineSegment, 'id' | 'startTs' | 'endTs'>>,
): TimelineSegment[] {
  return segments.map((s) => (s.id === segmentId ? { ...s, ...patch } : { ...s }));
}

export function findActiveSegmentAt(
  segments: readonly TimelineSegment[],
  ts: number,
): TimelineSegment | null {
  if (segments.length === 0) return null;
  const exact = segments.find((s) => ts >= s.startTs && ts < s.endTs);
  if (exact) return exact;
  if (ts >= segments[segments.length - 1].endTs) return segments[segments.length - 1];
  return segments[0];
}

export function findActiveBlurBoxesAt(
  boxes: readonly BlurBox[],
  ts: number,
  channel?: string,
): BlurBox[] {
  return boxes.filter((b) => {
    if (ts < b.startTs || ts > b.endTs) return false;
    return channel ? b.channel === channel : true;
  });
}
