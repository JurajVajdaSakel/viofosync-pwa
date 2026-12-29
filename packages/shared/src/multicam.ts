export interface DriftCorrection {
  action: 'none' | 'rate' | 'seek';
  rate: number;
  drift: number;
  targetTime?: number;
}

const DRIFT_DEADBAND_S = 0.025;
const DRIFT_SEEK_THRESHOLD_S = 0.12;
const RATE_MIN = 0.97;
const RATE_MAX = 1.03;

/**
 * Computes master-follower synchronization correction for multi-channel playback:
 * - |drift| < 25ms: untouched
 * - 25ms <= |drift| <= 120ms: gentle playbackRate steering (0.97..1.03 × baseRate)
 * - |drift| > 120ms: hard seek snap
 */
export function computeDriftCorrection(
  masterTime: number,
  followerTime: number,
  baseRate = 1,
): DriftCorrection {
  const drift = followerTime - masterTime;
  const absDrift = Math.abs(drift);
  if (absDrift < DRIFT_DEADBAND_S) {
    return { action: 'none', rate: baseRate, drift };
  }
  if (absDrift <= DRIFT_SEEK_THRESHOLD_S) {
    const mult = Math.min(RATE_MAX, Math.max(RATE_MIN, 1 - drift * 0.35));
    return { action: 'rate', rate: Number((baseRate * mult).toFixed(4)), drift };
  }
  return {
    action: 'seek',
    rate: baseRate,
    drift,
    targetTime: Math.max(0, masterTime),
  };
}
