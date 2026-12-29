import type { ArchiveCaptureGroupDto, ArchiveClipSlotDto, CameraChannel, CollageLayoutId } from '@viofosync/shared';
import { resolveVideoSrc, type MirrorMap } from './multicam-sync';

export function sortSlotsWithOverride(
  cap: ArchiveCaptureGroupDto | null,
  override: CameraChannel | null,
): ArchiveClipSlotDto[] {
  if (!cap) return [];
  const list = Object.values(cap.slots).filter((s): s is ArchiveClipSlotDto => Boolean(s));
  if (!override) return list;
  const idx = list.findIndex((s) => s.channel === override);
  if (idx > 0) {
    const [picked] = list.splice(idx, 1);
    list.unshift(picked);
  }
  return list;
}

export function nextCaptureUrls(
  next: ArchiveCaptureGroupDto | null,
  builtIds: ReadonlySet<number>,
): string[] {
  if (!next) return [];
  return Object.values(next.slots)
    .filter((s): s is ArchiveClipSlotDto => Boolean(s))
    .map((s) => resolveVideoSrc(s.id, s.has_proxy || builtIds.has(s.id)));
}

export const COLLAGE_GRID_CLASSES: Record<CollageLayoutId, string> = {
  hero_split: 'grid grid-cols-2 gap-1',
  cinema_asymmetric: 'grid grid-cols-3 gap-1',
  quad_map: 'grid grid-cols-2 gap-1',
  vertical_9_16: 'flex flex-col max-w-sm mx-auto gap-1',
  dual_pip: 'relative aspect-video',
};

export function collageCellClass(layout: CollageLayoutId, index: number): string {
  if (layout === 'hero_split' && index === 0) return 'col-span-2 aspect-[21/9]';
  if (layout === 'cinema_asymmetric' && index === 0) return 'col-span-2 row-span-2 aspect-video';
  if (layout === 'dual_pip') {
    if (index === 0) return 'absolute inset-0';
    const corner = index === 1 ? 'top-2' : 'bottom-2';
    return `absolute ${corner} right-2 w-1/4 aspect-video border border-white/40 rounded z-10 cursor-pointer`;
  }
  return 'aspect-video';
}

export function restoreVideosAfterTierSwitch(
  videos: readonly HTMLVideoElement[],
  applyRestore: () => void,
): void {
  if (videos.length === 0 || videos.every((v) => v.readyState >= 1)) {
    applyRestore();
    return;
  }
  let remaining = videos.length;
  const onMeta = () => {
    remaining -= 1;
    if (remaining <= 0) applyRestore();
  };
  for (const v of videos) {
    if (v.readyState >= 1) onMeta();
    else v.addEventListener('loadedmetadata', onMeta, { once: true });
  }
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
