/**
 * Pure parsers and sanitizers for Novatek/Viofo HTTP XML responses.
 * All helpers return `null` (or throw validation errors on writes) when
 * responses are unsupported, malformed, or indicate a non-zero error status.
 */

export function parseStatusOk(tags: Readonly<Record<string, string>>): boolean {
  const status = tags.Status;
  if (status === undefined || status === '') return false;
  return /^-?\d+$/.test(status) && Number(status) === 0;
}

function hasErrorStatus(tags: Readonly<Record<string, string>>): boolean {
  const status = tags.Status;
  if (status === undefined || status === '') return false;
  return !(/^-?\d+$/.test(status) && Number(status) === 0);
}

/**
 * Parses a non-negative integer field (`Value`, etc.) rejecting error statuses.
 */
export function parseNonNegativeInt(
  tags: Readonly<Record<string, string>>,
  key = 'Value',
): number | null {
  if (hasErrorStatus(tags)) return null;
  const raw = tags[key]?.trim();
  if (!raw || !/^\d+$/.test(raw)) return null;
  const val = Number(raw);
  return Number.isSafeInteger(val) && val >= 0 ? val : null;
}

/**
 * Parses vehicle battery voltage from cmd=9344.
 * Handles volt strings ("12.6", "12.6V"), deci-volts ("124" = 12.4V), and millivolts ("12600" = 12.6V).
 * Accepts only plausible 12V/24V automotive voltages in [5.0, 36.0] V.
 */
export function parseVoltageVolts(tags: Readonly<Record<string, string>>): number | null {
  if (hasErrorStatus(tags)) return null;
  const raw = (tags.Value ?? tags.String ?? '').trim().replace(/v$/i, '').trim();
  if (!raw || !/^\d+(?:\.\d+)?$/.test(raw)) return null;
  let num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  if (num >= 5000 && num <= 36000) num /= 1000;
  else if (num >= 100 && num <= 360) num /= 10;
  if (num < 5 || num > 36) return null;
  return Math.round(num * 100) / 100;
}

/**
 * Parses hardwire ACC connection status from cmd=9345 (`1` = connected, `0` = USB only).
 */
export function parseAccConnected(tags: Readonly<Record<string, string>>): boolean | null {
  if (hasErrorStatus(tags)) return null;
  const raw = tags.Value?.trim();
  if (raw === '1') return true;
  if (raw === '0') return false;
  return null;
}

const SAFE_RTSP_PATH_RE = /^[A-Za-z0-9._/-]{1,48}$/;

/**
 * Extracts and validates the RTSP stream path from a cmd=2019 XML reply.
 * Returns null if missing, error-flagged, or unsafe.
 */
export function parseLiveViewRtspPath(tags: Readonly<Record<string, string>>): string | null {
  if (hasErrorStatus(tags)) return null;
  const raw = (tags.MovieLiveViewLink ?? tags.String ?? tags.Value ?? '').trim();
  if (!raw) return null;
  let candidate = raw;
  if (/^rtsp:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      candidate = parsed.pathname;
    } catch {
      return null;
    }
  }
  const clean = candidate.replace(/^\/+/, '');
  if (!clean || !SAFE_RTSP_PATH_RE.test(clean) || clean.includes('..')) return null;
  return clean;
}

/**
 * Parses the total file count returned by cmd=9328&str=querry.
 */
export function parsePagedFileCount(tags: Readonly<Record<string, string>>): number | null {
  if (hasErrorStatus(tags)) return null;
  for (const key of ['Value', 'Total', 'Num', 'Count']) {
    const val = parseNonNegativeInt(tags, key);
    if (val !== null) return val;
  }
  return null;
}

/**
 * Normalizes a camera file path to uppercase Windows format (`A:\DCIM\...`)
 * required by Novatek thumbnail/screen commands (cmd=4001 / cmd=4002).
 */
export function toCameraWindowsPath(filepath: string): string {
  const norm = filepath.trim().replace(/\//g, '\\').replace(/^\\+/, '');
  const withDrive = /^[A-Za-z]:\\/.test(norm) ? norm : `A:\\${norm}`;
  return withDrive.toUpperCase();
}

/**
 * Formats a camera recording path in drive form (`A:\DCIM\Movie\...`) while
 * preserving original folder/filename casing for Novatek `cmd=4003` deletes.
 */
export function toCameraDrivePath(filepath: string): string {
  const trimmed = filepath.trim();
  const driveMatch = /^([A-Za-z]):/.exec(trimmed);
  const drive = driveMatch ? `${driveMatch[1].toUpperCase()}:` : 'A:';
  const rest = trimmed
    .replace(/^[A-Za-z]:/, '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\//g, '\\');
  return `${drive}\\${rest}`;
}

/**
 * Returns the trailing filename segment from a camera path (normalizing `\` to `/`).
 */
export function cameraPathBasename(filepath: string): string {
  const norm = filepath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function isValidJpegBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

const HDR_TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Validates and normalizes Auto-HDR schedule times (`HH:MM` or `HH:MM:SS`)
 * to `HH:MM:SS`. Returns null if invalid.
 */
export function normalizeHdrTime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = HDR_TIME_RE.exec(raw.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = m[3] !== undefined ? Number(m[3]) : 0;
  if (hh > 23 || mm > 59 || ss > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export function parseHdrSchedule(
  tags: Readonly<Record<string, string>>,
): { start: string; end: string } | null {
  if (hasErrorStatus(tags)) return null;
  const start = normalizeHdrTime(tags.Start);
  const end = normalizeHdrTime(tags.End);
  if (!start || !end) return null;
  return { start, end };
}

/**
 * Sanitizes camera watermark text (plate or custom stamp) to safe printable
 * ASCII without XML/control characters. Throws on invalid input.
 */
export function sanitizeWatermarkText(raw: string, maxLen: number): string {
  const trimmed = raw.trim();
  if (trimmed.length > maxLen) {
    throw new Error(`Watermark text must be ${maxLen} characters or fewer`);
  }
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      throw new Error('Watermark text must use printable ASCII characters only');
    }
  }
  if (/[<>&"']/.test(trimmed)) {
    throw new Error('Watermark text cannot contain XML special characters (< > & " \')');
  }
  return trimmed;
}

export function formatClockStrings(date: Date): {
  yyyyMmDd: string;
  yyMmDd: string;
  hhMmSs: string;
} {
  const yyyy = String(date.getFullYear());
  const yy = yyyy.slice(-2);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return {
    yyyyMmDd: `${yyyy}-${mm}-${dd}`,
    yyMmDd: `${yy}-${mm}-${dd}`,
    hhMmSs: `${hh}:${min}:${ss}`,
  };
}



