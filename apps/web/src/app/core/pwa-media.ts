const DEFAULT_MAX_SHARE_FILE_BYTES = 50 * 1024 * 1024;

export interface ShareRequestOptions {
  title: string;
  fileUrl: string;
  filename: string;
  mime: string;
  shareUrl?: string;
  maxFileBytes?: number;
  knownBytes?: number;
}

function isSameOriginPath(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//');
}

function triggerAnchorDownload(fileUrl: string, filename: string): void {
  if (typeof document === 'undefined') return;
  const a = document.createElement('a');
  a.href = fileUrl;
  a.download = filename;
  a.click();
}

async function tryShareNativeFile(
  opts: ShareRequestOptions,
  maxBytes: number,
  nav: Partial<Navigator> | undefined,
): Promise<boolean> {
  if (!nav?.share || !nav.canShare || typeof File === 'undefined' || typeof fetch !== 'function') return false;
  if (!isSameOriginPath(opts.fileUrl)) return false;
  if (opts.knownBytes !== undefined && opts.knownBytes > maxBytes) return false;
  try {
    const res = await fetch(opts.fileUrl);
    if (!res.ok) return false;
    const blob = await res.blob();
    if (blob.size === 0 || blob.size > maxBytes) return false;
    const file = new File([blob], opts.filename, { type: opts.mime });
    if (!nav.canShare({ files: [file] })) return false;
    await nav.share({ title: opts.title, files: [file] });
    return true;
  } catch {
    return false;
  }
}

export async function shareLinkOrCopy(
  title: string,
  shareUrl: string,
  nav: Partial<Navigator> | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
): Promise<'url' | 'copied' | 'none'> {
  if (nav?.share) {
    try {
      await nav.share({ title, url: shareUrl });
      return 'url';
    } catch {
      // Fall through to clipboard
    }
  }
  if (nav?.clipboard?.writeText) {
    try {
      await nav.clipboard.writeText(shareUrl);
      return 'copied';
    } catch {
      // Fall through
    }
  }
  return 'none';
}

export async function shareFileOrLink(
  opts: ShareRequestOptions,
  nav: Partial<Navigator> | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
): Promise<'file' | 'url' | 'copied' | 'download'> {
  const maxBytes = opts.maxFileBytes ?? DEFAULT_MAX_SHARE_FILE_BYTES;
  if (await tryShareNativeFile(opts, maxBytes, nav)) return 'file';
  const fallback = await shareLinkOrCopy(opts.title, opts.shareUrl ?? opts.fileUrl, nav);
  if (fallback !== 'none') return fallback;
  triggerAnchorDownload(opts.fileUrl, opts.filename);
  return 'download';
}

export interface MediaSessionHandlers {
  onPlay: () => void;
  onPause: () => void;
  onSeekOffset: (deltaS: number) => void;
  onNext?: () => void;
}

export function bindMediaSession(
  meta: { title: string; day: string; thumbUrl?: string },
  handlers: MediaSessionHandlers,
  nav: Partial<Navigator> | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
): () => void {
  const ms = nav?.mediaSession;
  if (!ms) return () => undefined;

  if (typeof MediaMetadata !== 'undefined') {
    ms.metadata = new MediaMetadata({
      title: meta.title,
      artist: 'ViofoSync',
      album: meta.day,
      artwork: meta.thumbUrl ? [{ src: meta.thumbUrl, sizes: '320x180', type: 'image/jpeg' }] : [],
    });
  }
  ms.setActionHandler('play', () => handlers.onPlay());
  ms.setActionHandler('pause', () => handlers.onPause());
  ms.setActionHandler('seekbackward', () => handlers.onSeekOffset(-10));
  ms.setActionHandler('seekforward', () => handlers.onSeekOffset(10));
  if (handlers.onNext) ms.setActionHandler('nexttrack', () => handlers.onNext!());

  return () => {
    for (const action of ['play', 'pause', 'seekbackward', 'seekforward', 'nexttrack'] as MediaSessionAction[]) {
      try {
        ms.setActionHandler(action, null);
      } catch {
        // Ignore unsupported action
      }
    }
  };
}

export function bindCaptureMediaSession(
  keyTs: number | null,
  day: string | null,
  primaryClipId: number | null,
  handlers: MediaSessionHandlers,
): (() => void) | null {
  if (!keyTs) return null;
  return bindMediaSession(
    {
      title: `Capture ${new Date(keyTs * 1000).toLocaleTimeString()}`,
      day: day ?? '',
      thumbUrl: primaryClipId ? `/api/archive/clip/${primaryClipId}/thumb` : undefined,
    },
    handlers,
  );
}
