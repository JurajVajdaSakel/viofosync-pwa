import type { ArchiveJourneyDto } from '@viofosync/shared';

export const MAX_GRADIENT_JOURNEYS = 16;

interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface SpeedStop {
  readonly speed: number;
  readonly hex: string;
  readonly rgb: RgbColor;
}

const SPEED_STOPS: readonly SpeedStop[] = [
  { speed: 0, hex: '#38bdf8', rgb: { r: 0x38, g: 0xbd, b: 0xf8 } },
  { speed: 8, hex: '#22c55e', rgb: { r: 0x22, g: 0xc5, b: 0x5e } },
  { speed: 18, hex: '#eab308', rgb: { r: 0xea, g: 0xb3, b: 0x08 } },
  { speed: 28, hex: '#ef4444', rgb: { r: 0xef, g: 0x44, b: 0x44 } },
];

export interface JourneyGradientRoute {
  journeyIndex: number;
  feature: {
    type: 'Feature';
    properties: { journey_index: number; avg_speed_mps: number };
    geometry: { type: 'LineString'; coordinates: Array<[number, number]> };
  };
  gradientExpression: unknown[];
}

export function speedColorExpression(prop: string): unknown[] {
  return [
    'interpolate',
    ['linear'],
    ['get', prop],
    SPEED_STOPS[0].speed, SPEED_STOPS[0].hex,
    SPEED_STOPS[1].speed, SPEED_STOPS[1].hex,
    SPEED_STOPS[2].speed, SPEED_STOPS[2].hex,
    SPEED_STOPS[3].speed, SPEED_STOPS[3].hex,
  ];
}

function projectMercatorX(lon: number): number {
  return lon / 360 + 0.5;
}

function projectMercatorY(lat: number): number {
  const sin = Math.max(-0.999999, Math.min(0.999999, Math.sin((lat * Math.PI) / 180)));
  const y = 0.5 - (0.25 * Math.log((1 + sin) / (1 - sin))) / Math.PI;
  return y < 0 ? 0 : y > 1 ? 1 : y;
}

function toHexChannel(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
}

function speedToRgb(speedMps: number): RgbColor {
  const s = Number.isFinite(speedMps) ? Math.min(28, Math.max(0, speedMps)) : 0;
  for (let i = 1; i < SPEED_STOPS.length; i++) {
    const a = SPEED_STOPS[i - 1];
    const b = SPEED_STOPS[i];
    if (s <= b.speed) {
      const t = (s - a.speed) / (b.speed - a.speed);
      return {
        r: Math.round(a.rgb.r + (b.rgb.r - a.rgb.r) * t),
        g: Math.round(a.rgb.g + (b.rgb.g - a.rgb.g) * t),
        b: Math.round(a.rgb.b + (b.rgb.b - a.rgb.b) * t),
      };
    }
  }
  return SPEED_STOPS[SPEED_STOPS.length - 1].rgb;
}

function rgbToHex(color: RgbColor): string {
  return `#${toHexChannel(color.r)}${toHexChannel(color.g)}${toHexChannel(color.b)}`;
}

function findMaxColorErrorPivot(
  progress: readonly number[],
  rgbs: readonly RgbColor[],
  first: number,
  last: number,
  epsilon: number,
): number {
  const pA = progress[first];
  const span = progress[last] - pA;
  const cA = rgbs[first];
  const cB = rgbs[last];
  let maxErr = epsilon;
  let pivot = -1;
  for (let i = first + 1; i < last; i++) {
    const t = span > 0 ? (progress[i] - pA) / span : 0;
    const c = rgbs[i];
    const err = Math.max(
      Math.abs(c.r - (cA.r + (cB.r - cA.r) * t)),
      Math.abs(c.g - (cA.g + (cB.g - cA.g) * t)),
      Math.abs(c.b - (cA.b + (cB.b - cA.b) * t)),
    );
    if (err > maxErr) {
      maxErr = err;
      pivot = i;
    }
  }
  return pivot;
}

function simplifyColorSeries(progress: readonly number[], rgbs: readonly RgbColor[], epsilon: number): number[] {
  const n = progress.length;
  if (n <= 2) return n === 2 ? [0, 1] : [0];
  const kept = new Uint8Array(n);
  kept[0] = 1;
  kept[n - 1] = 1;

  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    const pivot = findMaxColorErrorPivot(progress, rgbs, first, last, epsilon);
    if (pivot === -1) continue;
    kept[pivot] = 1;
    if (pivot - first > 1) stack.push([first, pivot]);
    if (last - pivot > 1) stack.push([pivot, last]);
  }

  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (kept[i]) out.push(i);
  }
  return out;
}

function reduceIndices(progress: readonly number[], rgbs: readonly RgbColor[], maxStops: number): number[] {
  const limit = Math.max(2, Math.floor(maxStops));
  let epsilon = 8;
  let indices = simplifyColorSeries(progress, rgbs, epsilon);
  for (let iter = 0; iter < 6 && indices.length > limit; iter++) {
    epsilon *= 2;
    indices = simplifyColorSeries(progress, rgbs, epsilon);
  }
  if (indices.length <= limit) return indices;

  const subsampled: number[] = [indices[0]];
  const interiorTarget = limit - 2;
  if (interiorTarget > 0) {
    const lastIdx = indices.length - 1;
    for (let k = 1; k <= interiorTarget; k++) {
      const pos = Math.round((k * lastIdx) / (interiorTarget + 1));
      const candidate = indices[pos];
      if (candidate !== subsampled[subsampled.length - 1] && candidate !== indices[lastIdx]) {
        subsampled.push(candidate);
      }
    }
  }
  subsampled.push(indices[indices.length - 1]);
  return subsampled;
}

export function buildJourneyGradientRoute(
  journey: ArchiveJourneyDto,
  maxStops = 256,
): JourneyGradientRoute | null {
  if (journey.points.length < 2) return null;

  const coords: Array<[number, number]> = [];
  const cumDist: number[] = [];
  const rgbs: RgbColor[] = [];

  let prevMx = 0;
  let prevMy = 0;
  let totalDist = 0;

  for (const pt of journey.points) {
    const mx = projectMercatorX(pt.lon);
    const my = projectMercatorY(pt.lat);
    if (coords.length > 0) {
      const segLen = Math.hypot(mx - prevMx, my - prevMy);
      if (segLen <= 1e-12) continue;
      totalDist += segLen;
    }
    coords.push([pt.lon, pt.lat]);
    cumDist.push(totalDist);
    rgbs.push(speedToRgb(pt.speed_mps));
    prevMx = mx;
    prevMy = my;
  }

  if (coords.length < 2 || totalDist <= 1e-12) return null;

  const progress = cumDist.map((d) => d / totalDist);
  progress[0] = 0;
  progress[progress.length - 1] = 1;

  const keptIndices = reduceIndices(progress, rgbs, maxStops);
  const flatStops: Array<number | string> = [0, rgbToHex(rgbs[0])];
  let lastP = 0;
  for (let k = 1; k < keptIndices.length - 1; k++) {
    const idx = keptIndices[k];
    const p = progress[idx];
    if (p > lastP + 1e-6 && p < 1 - 1e-6) {
      flatStops.push(p, rgbToHex(rgbs[idx]));
      lastP = p;
    }
  }
  flatStops.push(1, rgbToHex(rgbs[rgbs.length - 1]));

  return {
    journeyIndex: journey.index,
    feature: {
      type: 'Feature',
      properties: { journey_index: journey.index, avg_speed_mps: journey.avg_speed_mps },
      geometry: { type: 'LineString', coordinates: coords },
    },
    gradientExpression: ['interpolate', ['linear'], ['line-progress'], ...flatStops],
  };
}
