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
  pipPosition?: 'top_right' | 'top_left' | 'bottom_right' | 'bottom_left';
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
