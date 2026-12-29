import { computeDriftCorrection, type CameraChannel } from '@viofosync/shared';

export type MirrorMap = Partial<Record<CameraChannel, boolean>>;

const MIRROR_STORAGE_KEY = 'viofosync_channel_mirrors';

export function loadMirrorPrefs(): MirrorMap {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(MIRROR_STORAGE_KEY) : null;
    return raw ? (JSON.parse(raw) as MirrorMap) : {};
  } catch {
    return {};
  }
}

export function saveMirrorPrefs(prefs: MirrorMap): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(MIRROR_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {
    // Ignore quota errors
  }
}

export interface VideoSlotHandle {
  channel: CameraChannel;
  video: HTMLVideoElement;
}

/**
 * Master-follower multi-channel synchronization engine:
 * - Master (`front` or first active slot) drives audio + timeline clock.
 * - Followers align via `computeDriftCorrection()` on `requestVideoFrameCallback`
 *   (falling back to `requestAnimationFrame`).
 * - Group buffering lock pauses healthy peers when any active lens stalls.
 * - Double-buffers next capture segment URLs when within 5s of EOF.
 */
export class MultiCamSyncController {
  private master: VideoSlotHandle | null = null;
  private followers: VideoSlotHandle[] = [];
  private baseRate = 1;
  private rafId: number | null = null;
  private rvfcId: number | null = null;
  private waitingSet = new Set<CameraChannel>();
  private shouldBePlaying = false;
  private preloadedKey: number | null = null;
  private standbyVideos: HTMLVideoElement[] = [];
  private cleanupFns: Array<() => void> = [];

  attach(slots: readonly VideoSlotHandle[], masterChannel?: CameraChannel): void {
    this.detach();
    if (slots.length === 0) return;
    this.master = slots.find((s) => s.channel === masterChannel) ?? slots.find((s) => s.channel === 'front') ?? slots[0];
    this.followers = slots.filter((s) => s.channel !== this.master!.channel);

    for (const slot of [this.master, ...this.followers]) {
      const onWaiting = () => this.handleWaiting(slot.channel);
      const onCanPlay = () => this.handleReady(slot.channel);
      slot.video.addEventListener('waiting', onWaiting);
      slot.video.addEventListener('canplay', onCanPlay);
      slot.video.addEventListener('playing', onCanPlay);
      this.cleanupFns.push(() => {
        slot.video.removeEventListener('waiting', onWaiting);
        slot.video.removeEventListener('canplay', onCanPlay);
        slot.video.removeEventListener('playing', onCanPlay);
      });
    }
    this.scheduleTick();
  }

  detach(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (this.rvfcId !== null && this.master) {
      const cancel = (this.master.video as HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void })
        .cancelVideoFrameCallback;
      cancel?.call(this.master.video, this.rvfcId);
    }
    this.rvfcId = null;
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns = [];
    this.waitingSet.clear();
    this.master = null;
    this.followers = [];
  }

  clearStandby(): void {
    for (const v of this.standbyVideos) {
      v.src = '';
      v.load?.();
    }
    this.standbyVideos = [];
    this.preloadedKey = null;
  }

  setBaseRate(rate: number): void {
    this.baseRate = rate;
    if (this.master) this.master.video.playbackRate = rate;
    for (const f of this.followers) f.video.playbackRate = rate;
  }

  async playAll(): Promise<void> {
    this.shouldBePlaying = true;
    const all = this.master ? [this.master, ...this.followers] : [];
    await Promise.allSettled(all.map((s) => s.video.play()));
  }

  pauseAll(): void {
    this.shouldBePlaying = false;
    if (this.master) this.master.video.pause();
    for (const f of this.followers) f.video.pause();
  }

  seekAll(timeSec: number): void {
    const t = Math.max(0, timeSec);
    if (this.master) this.master.video.currentTime = t;
    for (const f of this.followers) {
      f.video.currentTime = t;
      f.video.playbackRate = this.baseRate;
    }
  }

  syncOnce(): void {
    if (!this.master) return;
    const masterTime = this.master.video.currentTime;
    for (const f of this.followers) {
      if (f.video.readyState < 1) continue;
      const corr = computeDriftCorrection(masterTime, f.video.currentTime, this.baseRate);
      if (corr.action === 'seek' && corr.targetTime !== undefined) {
        f.video.currentTime = corr.targetTime;
        f.video.playbackRate = corr.rate;
      } else if (corr.action === 'rate') {
        f.video.playbackRate = corr.rate;
      } else if (f.video.playbackRate !== this.baseRate) {
        f.video.playbackRate = this.baseRate;
      }
    }
  }

  maybePreloadNext(nextKey: number | null, nextUrls: readonly string[], remainingSec: number): boolean {
    if (nextKey === null || nextUrls.length === 0 || remainingSec > 5 || this.preloadedKey === nextKey) {
      return false;
    }
    this.clearStandby();
    this.preloadedKey = nextKey;
    if (typeof document === 'undefined') return true;
    for (const url of nextUrls) {
      const el = document.createElement('video');
      el.preload = 'auto';
      el.muted = true;
      el.src = url;
      this.standbyVideos.push(el);
    }
    return true;
  }

  get isBufferingLocked(): boolean {
    return this.waitingSet.size > 0;
  }

  private handleWaiting(ch: CameraChannel): void {
    this.waitingSet.add(ch);
    if (this.master && !this.master.video.paused) {
      this.master.video.pause();
      for (const f of this.followers) f.video.pause();
    }
  }

  private handleReady(ch: CameraChannel): void {
    this.waitingSet.delete(ch);
    if (this.waitingSet.size === 0 && this.shouldBePlaying && this.master?.video.paused) {
      void this.playAll();
    }
  }

  private scheduleTick(): void {
    if (!this.master) return;
    const vid = this.master.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    const tick = () => {
      this.syncOnce();
      this.scheduleTick();
    };
    if (typeof vid.requestVideoFrameCallback === 'function') {
      this.rvfcId = vid.requestVideoFrameCallback(tick);
    } else if (typeof requestAnimationFrame === 'function') {
      this.rafId = requestAnimationFrame(tick);
    }
  }
}

export function resolveVideoSrc(clipId: number, useProxy: boolean): string {
  return useProxy
    ? `/api/archive/clip/${clipId}/video?inline=1&proxy=1`
    : `/api/archive/clip/${clipId}/video?inline=1`;
}
