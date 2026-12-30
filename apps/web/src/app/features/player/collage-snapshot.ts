import type { ArchiveCaptureGroupDto, ArchiveClipSlotDto, CameraChannel, CollageLayoutId } from '@viofosync/shared';
import { resolveVideoSrc, type MirrorMap } from './multicam-sync';

export const DEFAULT_CHANNEL_ORDER: readonly CameraChannel[] = ['front', 'rear', 'interior', 'tele'];
const ORDER_STORAGE_KEY = 'viofosync_collage_order';

export function loadChannelOrder(): CameraChannel[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(ORDER_STORAGE_KEY) : null;
    if (!raw) return [...DEFAULT_CHANNEL_ORDER];
    const parsed = JSON.parse(raw) as CameraChannel[];
    const valid = parsed.filter((c) => DEFAULT_CHANNEL_ORDER.includes(c));
    for (const ch of DEFAULT_CHANNEL_ORDER) {
      if (!valid.includes(ch)) valid.push(ch);
    }
    return valid;
  } catch {
    return [...DEFAULT_CHANNEL_ORDER];
  }
}

export function saveChannelOrder(order: readonly CameraChannel[]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(order));
    }
  } catch {
    // Ignore quota errors
  }
}

export function promoteChannelToHero(order: readonly CameraChannel[], ch: CameraChannel): CameraChannel[] {
  const base = order.length > 0 ? [...order] : [...DEFAULT_CHANNEL_ORDER];
  const rest = base.filter((c) => c !== ch);
  return [ch, ...rest];
}

export function swapChannelSlots(
  order: readonly CameraChannel[],
  chA: CameraChannel,
  chB: CameraChannel,
): CameraChannel[] {
  const next = [...order];
  const idxA = next.indexOf(chA);
  const idxB = next.indexOf(chB);
  if (idxA === -1 || idxB === -1) return next;
  [next[idxA], next[idxB]] = [next[idxB], next[idxA]];
  return next;
}

export function sortSlotsWithOverride(
  cap: ArchiveCaptureGroupDto | null,
  orderOrOverride: readonly CameraChannel[] | CameraChannel | null,
): ArchiveClipSlotDto[] {
  if (!cap) return [];
  const list = Object.values(cap.slots).filter((s): s is ArchiveClipSlotDto => Boolean(s));
  const order: readonly CameraChannel[] = Array.isArray(orderOrOverride)
    ? orderOrOverride
    : orderOrOverride
      ? promoteChannelToHero(DEFAULT_CHANNEL_ORDER, orderOrOverride as CameraChannel)
      : DEFAULT_CHANNEL_ORDER;
  const rank = (ch: CameraChannel) => {
    const idx = order.indexOf(ch);
    return idx === -1 ? 99 : idx;
  };
  return [...list].sort((a, b) => rank(a.channel) - rank(b.channel));
}

export function nextCaptureUrls(
  next: ArchiveCaptureGroupDto | null,
  builtIds: ReadonlySet<number>,
): string[] {
  if (!next) return [];
  const ordered = sortSlotsWithOverride(next, DEFAULT_CHANNEL_ORDER);
  return ordered.map((s) => resolveVideoSrc(s.id, s.has_proxy || builtIds.has(s.id)));
}

export const COLLAGE_GRID_CLASSES: Record<CollageLayoutId, string> = {
  hero_split: 'grid grid-cols-2 gap-1',
  cinema_asymmetric: 'grid grid-cols-3 gap-1',
  quad_map: 'grid grid-cols-2 gap-1',
  vertical_9_16: 'flex flex-col max-w-sm mx-auto gap-1',
  dual_pip: 'relative aspect-video min-h-[280px] w-full',
};

export function collageCellClass(layout: CollageLayoutId, index: number): string {
  if (layout === 'hero_split' && index === 0) return 'relative col-span-2 aspect-[21/9]';
  if (layout === 'cinema_asymmetric' && index === 0) return 'relative col-span-2 row-span-2 aspect-video';
  if (layout === 'dual_pip') {
    if (index === 0) return 'relative w-full h-full min-h-[280px]';
    const corner = index === 1 ? 'top-3' : 'bottom-3';
    return `absolute ${corner} right-3 w-[28%] min-w-[140px] max-w-[320px] aspect-video border-2 border-white/75 rounded-lg shadow-2xl z-20 cursor-pointer overflow-hidden bg-black`;
  }
  return 'relative aspect-video';
}

export function restoreVideosAfterTierSwitch(
  videos: readonly HTMLVideoElement[],
  applyRestore: () => void,
  opts?: { minReadyState?: number; timeoutMs?: number },
): () => void {
  const minReadyState = opts?.minReadyState ?? 1;
  const timeoutMs = opts?.timeoutMs ?? 3000;
  const readyEvent = minReadyState >= 3 ? 'canplay' : 'loadedmetadata';

  if (videos.length === 0 || videos.every((v) => v.readyState >= minReadyState)) {
    applyRestore();
    return () => {};
  }

  let remaining = videos.length;
  let fired = false;
  const cleanups: Array<() => void> = [];

  const cleanup = () => {
    clearTimeout(fallback);
    for (const fn of cleanups) fn();
    cleanups.length = 0;
  };

  const finish = () => {
    if (fired) return;
    fired = true;
    cleanup();
    applyRestore();
  };

  const onReady = () => {
    remaining -= 1;
    if (remaining <= 0) finish();
  };

  const fallback = setTimeout(finish, timeoutMs);

  for (const v of videos) {
    if (v.readyState >= minReadyState) {
      onReady();
      continue;
    }
    if (minReadyState >= 3 && v.preload !== 'auto') {
      v.preload = 'auto';
    }
    let settled = false;
    const handler = () => {
      if (settled) return;
      settled = true;
      onReady();
    };
    v.addEventListener(readyEvent, handler, { once: true });
    v.addEventListener('error', handler, { once: true });
    cleanups.push(() => {
      v.removeEventListener(readyEvent, handler);
      v.removeEventListener('error', handler);
    });
  }

  return () => {
    fired = true;
    cleanup();
  };
}

export function downloadCollageSnapshot(
  videos: readonly HTMLVideoElement[],
  mirrors: MirrorMap,
  day: string | null,
  absoluteTs: number | null,
): void {
  if (videos.length === 0) return;
  const w = 640;
  const h = 360;
  const headerH = 44;
  const canvas = document.createElement('canvas');
  canvas.width = w * videos.length;
  canvas.height = h + headerH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 16px sans-serif';
  ctx.fillText(`ViofoSync 3CH Evidence — ${day ?? ''} @ ${absoluteTs ?? ''}`, 14, 28);

  videos.forEach((v, idx) => {
    const ch = v.getAttribute('data-channel') as CameraChannel;
    ctx.save();
    if (mirrors[ch]) {
      ctx.translate(idx * w + w, headerH);
      ctx.scale(-1, 1);
      ctx.drawImage(v, 0, 0, w, h);
    } else {
      ctx.drawImage(v, idx * w, headerH, w, h);
    }
    ctx.restore();
  });

  const link = document.createElement('a');
  link.href = canvas.toDataURL('image/png');
  link.download = `viofosync_3ch_${absoluteTs ?? Date.now()}.png`;
  link.click();
}
