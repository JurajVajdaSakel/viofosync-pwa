export interface SizeTargetPlan {
  width: number;
  height: number;
  videoBps: number;
  audioBps: number;
  maxrateBps: number;
  bufsizeBps: number;
}

const AUDIO_BPS_SOCIAL = 96_000;
const MIN_VIDEO_BPS = 400_000;
const CONTAINER_OVERHEAD_FACTOR = 0.92;

function toEven(v: number): number {
  return Math.max(2, Math.floor(v / 2) * 2);
}

function ceilingForBitrate(rawVideoBps: number): { w: number; h: number } {
  if (rawVideoBps >= 2_500_000) return { w: 1920, h: 1080 };
  if (rawVideoBps >= 900_000) return { w: 1280, h: 720 };
  return { w: 960, h: 540 };
}

/**
 * Duration-based bitrate & resolution step-down planner for size-targeted
 * social exports (<25 MB Discord/Email, <50 MB).
 */
export function computeSizeTargetPlan(
  targetBytes: number,
  durationS: number,
  maxSourceW: number,
  maxSourceH: number,
): SizeTargetPlan {
  const safeDur = Math.max(1, durationS);
  const payloadBps = Math.floor((targetBytes * 8 * CONTAINER_OVERHEAD_FACTOR) / safeDur);
  const rawVideoBps = payloadBps - AUDIO_BPS_SOCIAL;
  const ceiling = ceilingForBitrate(rawVideoBps);
  const width = toEven(Math.min(Math.max(2, maxSourceW), ceiling.w));
  const height = toEven(Math.min(Math.max(2, maxSourceH), ceiling.h));
  const videoBps = Math.max(MIN_VIDEO_BPS, rawVideoBps);
  return {
    width,
    height,
    videoBps,
    audioBps: AUDIO_BPS_SOCIAL,
    maxrateBps: Math.round(videoBps * 1.25),
    bufsizeBps: videoBps * 2,
  };
}
