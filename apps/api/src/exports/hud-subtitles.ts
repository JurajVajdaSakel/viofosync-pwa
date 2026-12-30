import type { HudBurnInOptions } from '@viofosync/shared';
import type { GpsPoint } from '../gps/mp4-gps.js';

export interface HudSegmentRange {
  startOffsetS: number;
  durationS: number;
  segment: {
    startTs: number;
  };
}

function pad(n: number, w = 2): string {
  return String(Math.floor(Math.max(0, n))).padStart(w, '0');
}

function fmtAssTime(sec: number): string {
  const s = Math.max(0, sec);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const cs = Math.min(99, Math.round((s - Math.floor(s)) * 100));
  return `${hh}:${pad(mm)}:${pad(ss)}.${pad(cs)}`;
}

function fmtUtcWallTime(tsSec: number): string {
  const iso = new Date(tsSec * 1000).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}');
}

export function escapeFfmpegFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function findNearestGpsPoint(sorted: readonly GpsPoint[], targetTs: number, maxDeltaS = 5): GpsPoint | null {
  if (sorted.length === 0) return null;
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].ts < targetTs) lo = mid + 1;
    else hi = mid;
  }
  const candA = sorted[lo];
  const candB = lo > 0 ? sorted[lo - 1] : candA;
  const best = Math.abs(candB.ts - targetTs) <= Math.abs(candA.ts - targetTs) ? candB : candA;
  return Math.abs(best.ts - targetTs) <= maxDeltaS ? best : null;
}

function formatHudLine(wallTs: number, pt: GpsPoint | null, hud: HudBurnInOptions): string {
  const parts: string[] = [];
  if (hud.showSpeed && pt) {
    const factor = hud.units === 'miles' ? 2.236936 : 3.6;
    const unitLabel = hud.units === 'miles' ? 'mph' : 'km/h';
    parts.push(`${Math.round(pt.speedMps * factor)} ${unitLabel}`);
  }
  if (hud.showTimestamp) {
    parts.push(fmtUtcWallTime(wallTs));
  }
  if (hud.showCoords && pt) {
    parts.push(`${pt.lat.toFixed(5)}, ${pt.lon.toFixed(5)}`);
  }
  return parts.length > 0 ? escapeAssText(parts.join('  |  ')) : '';
}

export function buildHudAssSubtitles(opts: {
  points: readonly GpsPoint[];
  segments: readonly HudSegmentRange[];
  hud: HudBurnInOptions;
  canvasW: number;
  canvasH: number;
}): string | null {
  const { hud } = opts;
  if (!hud.enabled || opts.segments.length === 0) return null;
  if (!hud.showSpeed && !hud.showTimestamp && !hud.showCoords) return null;

  const sortedPts = [...opts.points].sort((a, b) => a.ts - b.ts);
  const fontSize = Math.max(16, Math.round(opts.canvasH * 0.028));
  const margin = Math.max(16, Math.round(opts.canvasH * 0.03));

  const dialogues: Array<{ startS: number; endS: number; text: string }> = [];
  for (const seg of opts.segments) {
    const steps = Math.max(1, Math.ceil(seg.durationS));
    for (let i = 0; i < steps; i++) {
      const localStart = i;
      const localEnd = Math.min(seg.durationS, i + 1);
      if (localEnd <= localStart) continue;
      const wallTs = seg.segment.startTs + localStart;
      const pt = findNearestGpsPoint(sortedPts, wallTs);
      const text = formatHudLine(wallTs, pt, hud);
      if (!text) continue;
      const outStart = seg.startOffsetS + localStart;
      const outEnd = seg.startOffsetS + localEnd;
      const prev = dialogues[dialogues.length - 1];
      if (prev && prev.text === text && Math.abs(prev.endS - outStart) < 0.01) {
        prev.endS = outEnd;
      } else {
        dialogues.push({ startS: outStart, endS: outEnd, text });
      }
    }
  }
  if (dialogues.length === 0) return null;

  const lines = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${opts.canvasW}`,
    `PlayResY: ${opts.canvasH}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Hud,DejaVu Sans,${fontSize},&H00FFFFFF,&H00FFFFFF,&H66000000,&H99000000,1,0,0,0,100,100,0,0,3,6,0,1,${margin},${margin},${margin},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...dialogues.map((d) => `Dialogue: 0,${fmtAssTime(d.startS)},${fmtAssTime(d.endS)},Hud,,0,0,0,,${d.text}`),
  ];
  return `${lines.join('\n')}\n`;
}
