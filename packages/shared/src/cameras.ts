export interface CameraSpec {
  readonly letter: 'F' | 'R' | 'T' | 'I';
  readonly channel: 'front' | 'rear' | 'tele' | 'interior';
  readonly label: string;
  readonly gps: boolean;
}

export const CAMERAS: readonly CameraSpec[] = [
  { letter: 'F', channel: 'front', label: 'Front', gps: true },
  { letter: 'R', channel: 'rear', label: 'Rear', gps: false },
  { letter: 'T', channel: 'tele', label: 'Tele', gps: false },
  { letter: 'I', channel: 'interior', label: 'Interior', gps: false },
] as const;

export type CameraChannel = CameraSpec['channel'];
export type CameraLetter = CameraSpec['letter'];
export type ChannelOrOther = CameraChannel | 'other';

export const CAMERA_LETTERS = CAMERAS.map((c) => c.letter).join('');
export const GPS_CAMERA_LETTER: CameraLetter = CAMERAS.find((c) => c.gps)!.letter;

export const CHANNEL_FOR_LETTER: Record<string, CameraChannel> = Object.fromEntries(
  CAMERAS.map((c) => [c.letter, c.channel]),
);

export const CHANNEL_ORDER: readonly ChannelOrOther[] = [...CAMERAS.map((c) => c.channel), 'other'];

export const CHANNEL_LABELS: Record<ChannelOrOther, string> = {
  front: 'Front',
  rear: 'Rear',
  tele: 'Tele',
  interior: 'Interior',
  other: 'Other',
};

export function isGpsCamera(camera: string | null | undefined): boolean {
  if (!camera) return false;
  return camera[camera.length - 1].toUpperCase() === GPS_CAMERA_LETTER;
}

export function channelOf(camera: string | null | undefined): ChannelOrOther {
  if (!camera) return 'other';
  return CHANNEL_FOR_LETTER[camera[camera.length - 1].toUpperCase()] ?? 'other';
}

export function pairSlotOf(camera: string | null | undefined): CameraChannel {
  if (!camera) return 'rear';
  return CHANNEL_FOR_LETTER[camera[camera.length - 1].toUpperCase()] ?? 'rear';
}

const PARTNERS = CAMERAS.filter((c) => c.channel !== 'front').map((c) => c.channel);
const NON_REAR_PARTNERS = CAMERAS.filter((c) => c.channel !== 'front' && c.channel !== 'rear').map(
  (c) => c.channel,
);

export const JOIN_LETTER_FOR_TYPE: Record<string, CameraLetter> = Object.fromEntries(
  CAMERAS.map((c) => [`join_${c.channel}`, c.letter]),
);

export const PIP_PARTNER_FOR_TYPE: Record<string, CameraChannel> = {
  pip: 'rear',
  ...Object.fromEntries(NON_REAR_PARTNERS.map((ch) => [`pip_front_${ch}`, ch])),
  ...Object.fromEntries(PARTNERS.map((ch) => [`pip_${ch}`, ch])),
};

export const PIP_MAIN_FOR_TYPE: Record<string, CameraChannel> = {
  pip: 'front',
  ...Object.fromEntries(NON_REAR_PARTNERS.map((ch) => [`pip_front_${ch}`, 'front'])),
  ...Object.fromEntries(PARTNERS.map((ch) => [`pip_${ch}`, ch])),
};

export const EXPORT_JOB_TYPES: readonly string[] = [
  ...Object.keys(JOIN_LETTER_FOR_TYPE),
  ...Object.keys(PIP_PARTNER_FOR_TYPE),
];

export const LABEL_FOR_TYPE: Record<string, string> = {
  ...Object.fromEntries(CAMERAS.map((c) => [`join_${c.channel}`, c.channel])),
  pip: 'pip-front',
  ...Object.fromEntries(NON_REAR_PARTNERS.map((ch) => [`pip_front_${ch}`, `pip-front-${ch}`])),
  ...Object.fromEntries(PARTNERS.map((ch) => [`pip_${ch}`, `pip-${ch}`])),
};

const INSTANCE_SLUG_RE = /[^A-Za-z0-9._-]+/g;

export function instanceSlug(name: string | null | undefined): string {
  const slug = (name ?? '').replace(INSTANCE_SLUG_RE, '_').replace(/^[._-]+|[._-]+$/g, '');
  if (!slug || slug.toLowerCase() === 'viofosync') return 'viofosync';
  return slug;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDay(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatHm(d: Date): string {
  return `${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

export function buildExportBasename(clips: readonly { timestamp: number }[], label: string): string {
  const times = clips
    .map((c) => new Date(c.timestamp * 1000))
    .sort((a, b) => a.getTime() - b.getTime());
  const start = times[0];
  const end = times[times.length - 1];
  const count = times.length === 1 ? '1clip' : `${times.length}clips`;
  const startDay = formatDay(start);
  const endDay = formatDay(end);
  let stamp: string;
  if (startDay === endDay) {
    const startHm = formatHm(start);
    const endHm = formatHm(end);
    stamp = startHm === endHm ? `${startDay}_${startHm}` : `${startDay}_${startHm}-${endHm}`;
  } else {
    stamp = `${startDay}_to_${endDay}`;
  }
  return `${stamp}_${label}_${count}`;
}

export function parseClipIds(raw: string): number[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { clip_ids?: unknown }).clip_ids)
        ? (parsed as { clip_ids: unknown[] }).clip_ids
        : null;
    if (!list) return [];
    return list.map((x) => Number(x)).filter((n) => Number.isInteger(n));
  } catch {
    return [];
  }
}

export function exportDownloadName(
  jobType: string,
  clips: readonly { timestamp: number }[],
  jobId: number,
  instanceName = 'viofosync',
  ext = 'mp4',
): string {
  const label = LABEL_FOR_TYPE[jobType];
  if (!label || clips.length === 0) {
    return `${instanceSlug(instanceName)}_export_${jobId}.${ext}`;
  }
  return `${buildExportBasename(clips, label)}.${ext}`;
}

export function isRoSource(sourceDir: string | null | undefined): boolean {
  const norm = (sourceDir ?? '').replace(/\\/g, '/').toUpperCase();
  return norm.includes('/RO/') || norm.endsWith('/RO');
}
