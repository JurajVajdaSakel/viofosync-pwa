import { describe, expect, it, vi } from 'vitest';
import { bindMediaSession, shareFileOrLink, shareLinkOrCopy } from './pwa-media';

describe('pwa-media helpers', () => {
  it('falls back to URL share and clipboard copy when file share is unavailable', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const mode1 = await shareFileOrLink(
      {
        title: 'Clip',
        fileUrl: '/api/exports/1/file',
        filename: 'clip.mp4',
        mime: 'video/mp4',
        shareUrl: 'https://nas.local/s/abc',
      },
      { share },
    );
    expect(mode1).toBe('url');
    expect(share).toHaveBeenCalledWith({ title: 'Clip', url: 'https://nas.local/s/abc' });

    const writeText = vi.fn().mockResolvedValue(undefined);
    const mode2 = await shareFileOrLink(
      {
        title: 'Clip',
        fileUrl: '/api/exports/1/file',
        filename: 'clip.mp4',
        mime: 'video/mp4',
        shareUrl: 'https://nas.local/s/abc',
      },
      { clipboard: { writeText } as unknown as Clipboard },
    );
    expect(mode2).toBe('copied');
    expect(writeText).toHaveBeenCalledWith('https://nas.local/s/abc');

    expect(await shareLinkOrCopy('Clip', 'https://nas.local/s/abc', { clipboard: { writeText } as unknown as Clipboard })).toBe('copied');

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const mode3 = await shareFileOrLink(
      {
        title: 'Big Clip',
        fileUrl: '/api/exports/1/file',
        filename: 'big.mp4',
        mime: 'video/mp4',
        shareUrl: 'https://nas.local/s/big',
        knownBytes: 100 * 1024 * 1024,
        maxFileBytes: 50 * 1024 * 1024,
      },
      { share, canShare: () => true },
    );
    expect(mode3).toBe('url');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('binds and cleans up Media Session action handlers', () => {
    const handlers = new Map<string, ((...args: unknown[]) => void) | null>();
    const setActionHandler = vi.fn((action: string, cb: ((...args: unknown[]) => void) | null) => {
      handlers.set(action, cb);
    });
    const onPlay = vi.fn();
    const onPause = vi.fn();
    const onSeekOffset = vi.fn();
    const onNext = vi.fn();

    const dispose = bindMediaSession(
      { title: 'Capture', day: '2026-03-15' },
      { onPlay, onPause, onSeekOffset, onNext },
      { mediaSession: { metadata: null, setActionHandler } as unknown as MediaSession },
    );

    handlers.get('play')?.();
    handlers.get('pause')?.();
    handlers.get('seekbackward')?.();
    handlers.get('seekforward')?.();
    handlers.get('nexttrack')?.();
    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onSeekOffset).toHaveBeenNthCalledWith(1, -10);
    expect(onSeekOffset).toHaveBeenNthCalledWith(2, 10);
    expect(onNext).toHaveBeenCalledTimes(1);

    dispose();
    expect(handlers.get('play')).toBeNull();
    expect(handlers.get('nexttrack')).toBeNull();
  });
});
