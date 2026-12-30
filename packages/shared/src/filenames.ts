import { CAMERA_LETTERS, GPS_CAMERA_LETTER, channelOf, isGpsCamera, type CameraChannel } from './cameras.js';

export type EventKind = 'normal' | 'parking' | 'event';
export type GroupingMode = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface ParsedFilename {
  basename: string;
  /** Unix timestamp (seconds, interpreted in local wall-clock time). */
  timestamp: number;
  /** Wall-clock epoch seconds read as UTC (used for stable ordering/pairing). */
  captureEpoch: number;
  /** YYYY-MM-DD derived from filename. */
  dayKey: string;
  /** 14-digit YYYYMMDDHHMMSS normalized stamp. */
  captureKey: string;
  sequence: number;
  /** Full camera code, e.g. 'F', 'R', 'PF', 'ET', 'I'. */
  camera: string;
  /** Lens letter ('F'|'R'|'T'|'I'). */
  lensLetter: string;
  channel: CameraChannel | 'other';
  eventType: EventKind;
  isGpsLens: boolean;
  isCompact: boolean;
}

const STANDARD_RE = new RegExp(
  `^(\\d{4})_?(\\d{2})(\\d{2})_?(\\d{2})(\\d{2})(\\d{2})_(\\d{4,6})([PE]?)([${CAMERA_LETTERS}])\\.MP4$`,
  'i',
);
const SEQUENCELESS_RE = new RegExp(
  `^(\\d{4})_?(\\d{2})(\\d{2})_?(\\d{2})(\\d{2})(\\d{2})_([PE]?)([${CAMERA_LETTERS}])\\.MP4$`,
  'i',
);
const COMPACT_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_(\d{4,6})\.MP4$/i;

function buildParsed(
  basename: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  sequence: number,
  prefix: string,
  lensLetter: string,
  isCompact: boolean,
): ParsedFilename | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const localDate = new Date(year, month - 1, day, hour, minute, second);
  if (localDate.getFullYear() !== year || localDate.getMonth() !== month - 1 || localDate.getDate() !== day) {
    return null;
  }
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const p = prefix.toUpperCase();
  const lens = lensLetter.toUpperCase();
  const eventType: EventKind = p === 'P' ? 'parking' : p === 'E' ? 'event' : 'normal';
  const camera = `${p}${lens}`;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dayKey = `${year}-${pad2(month)}-${pad2(day)}`;
  const captureKey = `${year}${pad2(month)}${pad2(day)}${pad2(hour)}${pad2(minute)}${pad2(second)}`;
  return {
    basename,
    timestamp: Math.floor(localDate.getTime() / 1000),
    captureEpoch: Math.floor(utcMs / 1000),
    dayKey,
    captureKey,
    sequence,
    camera,
    lensLetter: lens,
    channel: channelOf(camera),
    eventType,
    isGpsLens: isCompact || isGpsCamera(camera),
    isCompact,
  };
}

interface FilenameRule {
  re: RegExp;
  extract: (m: RegExpExecArray) => { seq: number; prefix: string; lens: string; isCompact: boolean };
}

const FILENAME_RULES: readonly FilenameRule[] = [
  {
    re: STANDARD_RE,
    extract: (m) => ({ seq: Number(m[7]), prefix: m[8], lens: m[9], isCompact: false }),
  },
  {
    re: SEQUENCELESS_RE,
    extract: (m) => ({ seq: 0, prefix: m[7], lens: m[8], isCompact: false }),
  },
  {
    re: COMPACT_RE,
    extract: (m) => ({ seq: Number(m[7]), prefix: '', lens: GPS_CAMERA_LETTER, isCompact: true }),
  },
];

/**
 * Parses all 4 Viofo filename layouts:
 * 1. Standard: `YYYY_MMDD_HHMMSS_NNNN[PE]?[FRTI].MP4`
 * 2. No-year-sep: `YYYYMMDD_HHMMSS_NNNN[PE]?[FRTI].MP4`
 * 3. Sequence-less (A139 Pro): `YYYY_MMDD_HHMMSS_[PE]?[FRTI].MP4`
 * 4. Compact single-channel: `YYYYMMDDHHMMSS_NNNNNN.MP4`
 */
export function parseViofoFilename(input: string): ParsedFilename | null {
  const normalized = input.replace(/\\/g, '/');
  const slashIdx = normalized.lastIndexOf('/');
  const basename = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;

  for (const rule of FILENAME_RULES) {
    const m = rule.re.exec(basename);
    if (!m) continue;
    const { seq, prefix, lens, isCompact } = rule.extract(m);
    return buildParsed(
      basename,
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6]),
      seq,
      prefix,
      lens,
      isCompact,
    );
  }
  return null;
}

export function isViofoFilename(name: string): boolean {
  return parseViofoFilename(name) !== null;
}

/**
 * Resolves a canonical `YYYY-MM-DD` day key from an existing `day_key`,
 * daily `group_name`, Viofo filename, or fallback unix timestamp.
 */
export function resolveDayKey(
  basename: string,
  groupName: string | null | undefined,
  timestampSec: number,
  existingDayKey?: string | null,
): string {
  if (existingDayKey && /^\d{4}-\d{2}-\d{2}$/.test(existingDayKey)) return existingDayKey;
  if (groupName && /^\d{4}-\d{2}-\d{2}/.test(groupName)) return groupName.slice(0, 10);
  const fromName = parseViofoFilename(basename)?.dayKey;
  if (fromName) return fromName;
  const d = new Date(timestampSec * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isoWeek(date: Date): { year: number; week: number } {
  const tmp = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return { year: tmp.getUTCFullYear(), week };
}

export function groupingSubdir(timestampSec: number, grouping: GroupingMode, isRo = false): string {
  const d = new Date(timestampSec * 1000);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  let base = '';
  switch (grouping) {
    case 'none':
      base = '';
      break;
    case 'daily':
      base = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      break;
    case 'weekly': {
      const { year, week } = isoWeek(d);
      base = `${year}-W${pad2(week)}`;
      break;
    }
    case 'monthly':
      base = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
      break;
    case 'yearly':
      base = `${d.getFullYear()}`;
      break;
  }
  if (isRo) {
    return base ? `${base}/RO` : 'RO';
  }
  return base;
}
