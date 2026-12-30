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

export function releaseVideoElements(videos: readonly HTMLVideoElement[]): void {
  for (const v of videos) {
    try {
      v.pause();
      v.removeAttribute('src');
      v.load?.();
    } catch {
      // Ignore detached DOM errors
    }
  }
}

export interface VideoSlotHandle {
  channel: CameraChannel;
  video: HTMLVideoElement;
}

const STARTUP_GRACE_MS = 800;
const SEEK_COOLDOWN_MS = 1500;
const WAITING_DEBOUNCE_MS = 250;

/**
 * Master-follower multi-channel synchronization engine:
 * - Ticks ONLY while actively playing (stops RAF/rVFC immediately on pause/detach).
 * - Guards against startup/mid-seek oscillation with grace window & per-channel seek cooldown.
 * - Debounces transient `waiting` events before pausing peers, with a stall watchdog.
 * - Preloads at most 1 metadata-only standby element to avoid saturating HTTP/1.1's 6-socket pool.
 */
export class MultiCamSyncController {
  private master: VideoSlotHandle | null = null;
  private followers: VideoSlotHandle[] = [];
  private baseRate = 1;
  private rafId: number | null = null;
  private rvfcId: number | null = null;
  private waitingSet = new Set<CameraChannel>();
  private waitingDebounceTimers = new Map<CameraChannel, ReturnType<typeof setTimeout>>();
  private lastSeekAtMs = new Map<CameraChannel, number>();
  private playStartedAtMs = 0;
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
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
    if (this.shouldBePlaying) this.scheduleTick();
  }

  private cancelTicks(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (this.rvfcId !== null && this.master) {
      const cancel = (this.master.video as HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void })
        .cancelVideoFrameCallback;
      cancel?.call(this.master.video, this.rvfcId);
    }
    this.rvfcId = null;
  }

  private clearStallTimer(): void {
    if (this.stallTimer !== null) {
      clearTimeout(this.stallTimer);
      this.stallTimer = null;
    }
  }

  private clearWaitingDebounce(ch?: CameraChannel): void {
    if (ch !== undefined) {
      const t = this.waitingDebounceTimers.get(ch);
      if (t !== undefined) {
        clearTimeout(t);
        this.waitingDebounceTimers.delete(ch);
      }
      return;
    }
    for (const t of this.waitingDebounceTimers.values()) clearTimeout(t);
    this.waitingDebounceTimers.clear();
  }

  detach(): void {
    this.cancelTicks();
    this.clearStallTimer();
    this.clearWaitingDebounce();
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns = [];
    this.waitingSet.clear();
    this.lastSeekAtMs.clear();
    this.master = null;
    this.followers = [];
  }

  clearStandby(): void {
    releaseVideoElements(this.standbyVideos);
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
    this.playStartedAtMs = Date.now();
    this.waitingSet.clear();
    this.clearWaitingDebounce();
    this.clearStallTimer();
    this.lastSeekAtMs.clear();
    const all = this.master ? [this.master, ...this.followers] : [];
    await Promise.allSettled(all.map((s) => s.video.play()));
    this.scheduleTick();
  }

  pauseAll(): void {
    this.shouldBePlaying = false;
    this.cancelTicks();
    this.clearStallTimer();
    this.clearWaitingDebounce();
    this.waitingSet.clear();
    this.lastSeekAtMs.clear();
    if (this.master) this.master.video.pause();
    for (const f of this.followers) f.video.pause();
  }

  seekAll(timeSec: number): void {
    const t = Math.max(0, timeSec);
    this.lastSeekAtMs.clear();
    if (this.master) this.master.video.currentTime = t;
    for (const f of this.followers) {
      f.video.currentTime = t;
      f.video.playbackRate = this.baseRate;
    }
  }

  syncOnce(): void {
    if (!this.master) return;
    const m = this.master.video;
    if (m.paused || m.seeking || m.readyState < 3) return;
    const masterTime = m.currentTime;
    const now = Date.now();
    const inStartupGrace = this.playStartedAtMs > 0 && now - this.playStartedAtMs < STARTUP_GRACE_MS;

    for (const f of this.followers) {
      if (f.video.seeking || f.video.readyState < 2) continue;
      const corr = computeDriftCorrection(masterTime, f.video.currentTime, this.baseRate);
      if (corr.action === 'seek' && corr.targetTime !== undefined) {
        const lastSeek = this.lastSeekAtMs.get(f.channel) ?? 0;
        if (inStartupGrace || (lastSeek > 0 && now - lastSeek < SEEK_COOLDOWN_MS)) {
          f.video.playbackRate = Number((this.baseRate * (corr.drift > 0 ? 0.92 : 1.08)).toFixed(4));
        } else {
          this.lastSeekAtMs.set(f.channel, now);
          f.video.currentTime = corr.targetTime;
          f.video.playbackRate = corr.rate;
        }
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
    // Keep at most 1 metadata-only prefetch so HTTP/1.1's 6-connection pool never starves.
    const el = document.createElement('video');
    el.preload = 'metadata';
    el.muted = true;
    el.src = nextUrls[0];
    this.standbyVideos.push(el);
    return true;
  }

  get isBufferingLocked(): boolean {
    return this.waitingSet.size > 0;
  }

  get isTicking(): boolean {
    return this.rafId !== null || this.rvfcId !== null;
  }

  private findSlot(ch: CameraChannel): VideoSlotHandle | undefined {
    if (this.master?.channel === ch) return this.master;
    return this.followers.find((f) => f.channel === ch);
  }

  private handleWaiting(ch: CameraChannel): void {
    if (!this.shouldBePlaying) return;
    const slot = this.findSlot(ch);
    if (!slot || slot.video.seeking) return;
    if (this.waitingSet.has(ch) || this.waitingDebounceTimers.has(ch)) return;

    const timer = setTimeout(() => {
      this.waitingDebounceTimers.delete(ch);
      if (!this.shouldBePlaying) return;
      const cur = this.findSlot(ch);
      if (!cur || cur.video.seeking || cur.video.readyState >= 3) return;
      this.waitingSet.add(ch);
      if (this.master && !this.master.video.paused) {
        this.master.video.pause();
        for (const f of this.followers) f.video.pause();
      }
      this.clearStallTimer();
      this.stallTimer = setTimeout(() => {
        if (this.waitingSet.size > 0 && this.shouldBePlaying) {
          this.waitingSet.clear();
          void this.playAll();
        }
      }, 2500);
    }, WAITING_DEBOUNCE_MS);
    this.waitingDebounceTimers.set(ch, timer);
  }

  private handleReady(ch: CameraChannel): void {
    this.clearWaitingDebounce(ch);
    this.waitingSet.delete(ch);
    if (this.waitingSet.size === 0) {
      this.clearStallTimer();
      if (this.shouldBePlaying && this.master?.video.paused) {
        void this.playAll();
      }
    }
  }

  private scheduleTick(): void {
    this.cancelTicks();
    if (!this.master || !this.shouldBePlaying) return;
    const vid = this.master.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    const tick = () => {
      if (!this.shouldBePlaying) return;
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
