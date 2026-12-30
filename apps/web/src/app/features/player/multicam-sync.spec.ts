import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CHANNEL_ORDER,
  collageCellClass,
  promoteChannelToHero,
  restoreVideosAfterTierSwitch,
  sortSlotsWithOverride,
  swapChannelSlots,
} from './collage-snapshot';
import {
  MultiCamSyncController,
  loadMirrorPrefs,
  resolveVideoSrc,
  saveMirrorPrefs,
} from './multicam-sync';
import type { ArchiveCaptureGroupDto } from '@viofosync/shared';

type MockVideo = HTMLVideoElement & { emit: (e: string) => void; seeking: boolean; preload: string };

function mockVideo(initialTime = 0): MockVideo {
  const listeners = new Map<string, Set<() => void>>();
  const el = {
    currentTime: initialTime,
    playbackRate: 1,
    readyState: 4,
    paused: true,
    seeking: false,
    preload: 'metadata',
    play: async function () {
      this.paused = false;
    },
    pause: function () {
      this.paused = true;
    },
    addEventListener: (ev: string, fn: () => void) => {
      const s = listeners.get(ev) ?? new Set();
      s.add(fn);
      listeners.set(ev, s);
    },
    removeEventListener: (ev: string, fn: () => void) => {
      listeners.get(ev)?.delete(fn);
    },
    emit: (ev: string) => {
      for (const fn of [...(listeners.get(ev) ?? [])]) fn();
    },
  };
  return el as unknown as MockVideo;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('MultiCamSyncController', () => {
  it('steers small drift via playbackRate and hard-seeks large drift when master is playing', () => {
    const front = mockVideo(10.0);
    front.paused = false;
    const rear = mockVideo(10.07);
    const tele = mockVideo(10.5);
    const ctrl = new MultiCamSyncController();
    ctrl.attach(
      [
        { channel: 'front', video: front },
        { channel: 'rear', video: rear },
        { channel: 'tele', video: tele },
      ],
      'front',
    );
    ctrl.syncOnce();
    expect(rear.playbackRate).toBeLessThan(1);
    expect(rear.playbackRate).toBeGreaterThanOrEqual(0.92);
    expect(tele.currentTime).toBe(10.0);
    ctrl.detach();
  });

  it('skips sync when master is paused/unbuffered or follower is seeking', () => {
    const front = mockVideo(10.0);
    const tele = mockVideo(12.0);
    const ctrl = new MultiCamSyncController();
    ctrl.attach(
      [
        { channel: 'front', video: front },
        { channel: 'tele', video: tele },
      ],
      'front',
    );

    // Master paused -> no seek
    ctrl.syncOnce();
    expect(tele.currentTime).toBe(12.0);

    // Master not buffered (readyState < 3) -> no seek
    front.paused = false;
    front.readyState = 2;
    ctrl.syncOnce();
    expect(tele.currentTime).toBe(12.0);

    // Follower mid-seek -> no seek
    front.readyState = 4;
    tele.seeking = true;
    ctrl.syncOnce();
    expect(tele.currentTime).toBe(12.0);
    ctrl.detach();
  });

  it('applies startup grace window and per-channel hard-seek cooldown', async () => {
    vi.useFakeTimers();
    const front = mockVideo(10.0);
    const tele = mockVideo(10.6);
    const ctrl = new MultiCamSyncController();
    ctrl.attach(
      [
        { channel: 'front', video: front },
        { channel: 'tele', video: tele },
      ],
      'front',
    );
    await ctrl.playAll();

    // During 800ms startup grace -> rate steer only, no hard seek
    ctrl.syncOnce();
    expect(tele.currentTime).toBe(10.6);
    expect(tele.playbackRate).toBeLessThan(1);

    // After grace window -> first hard seek fires
    vi.advanceTimersByTime(900);
    ctrl.syncOnce();
    expect(tele.currentTime).toBe(10.0);

    // Within 1500ms cooldown -> rate steer only, no back-to-back hard seek
    tele.currentTime = 10.6;
    vi.advanceTimersByTime(500);
    ctrl.syncOnce();
    expect(tele.currentTime).toBe(10.6);
    expect(tele.playbackRate).toBeLessThan(1);

    // After cooldown expires -> hard seek allowed again
    vi.advanceTimersByTime(1100);
    ctrl.syncOnce();
    expect(tele.currentTime).toBe(10.0);
    ctrl.detach();
  });

  it('debounces waiting, ignores transient stalls and seeking, and resumes on canplay', async () => {
    vi.useFakeTimers();
    const front = mockVideo(0);
    const rear = mockVideo(0);
    const ctrl = new MultiCamSyncController();
    ctrl.attach([
      { channel: 'front', video: front },
      { channel: 'rear', video: rear },
    ]);
    await ctrl.playAll();
    expect(front.paused).toBe(false);
    expect(rear.paused).toBe(false);

    // Waiting while seeking is ignored
    rear.seeking = true;
    rear.readyState = 2;
    rear.emit('waiting');
    vi.advanceTimersByTime(300);
    expect(ctrl.isBufferingLocked).toBe(false);
    expect(front.paused).toBe(false);

    // Transient waiting (<250ms) cleared by canplay never pauses healthy peers
    rear.seeking = false;
    rear.emit('waiting');
    vi.advanceTimersByTime(100);
    rear.readyState = 4;
    rear.emit('canplay');
    vi.advanceTimersByTime(300);
    expect(ctrl.isBufferingLocked).toBe(false);
    expect(front.paused).toBe(false);

    // Sustained waiting (>=250ms) pauses peers and resumes together on canplay
    rear.readyState = 2;
    rear.emit('waiting');
    expect(front.paused).toBe(false);
    vi.advanceTimersByTime(260);
    expect(ctrl.isBufferingLocked).toBe(true);
    expect(front.paused).toBe(true);

    rear.readyState = 4;
    rear.emit('canplay');
    expect(ctrl.isBufferingLocked).toBe(false);
    expect(front.paused).toBe(false);
    ctrl.detach();
  });

  it('waits for canplay, promotes preload to auto, and cancels stale readiness callbacks', () => {
    const v1 = mockVideo(0);
    const v2 = mockVideo(0);
    v1.readyState = 1;
    v2.readyState = 1;
    let calls = 0;

    const cancel = restoreVideosAfterTierSwitch([v1, v2], () => {
      calls += 1;
    }, { minReadyState: 3, timeoutMs: 2000 });

    expect(v1.preload).toBe('auto');
    expect(v2.preload).toBe('auto');
    v1.emit('canplay');
    expect(calls).toBe(0);
    v2.emit('canplay');
    expect(calls).toBe(1);
    cancel();

    // Cancellation prevents stale callback from firing
    const v3 = mockVideo(0);
    v3.readyState = 1;
    let staleCalls = 0;
    const cancelStale = restoreVideosAfterTierSwitch([v3], () => {
      staleCalls += 1;
    }, { minReadyState: 3, timeoutMs: 2000 });
    cancelStale();
    v3.emit('canplay');
    expect(staleCalls).toBe(0);
  });

  it('preloads next capture only within 5s of EOF and persists mirror prefs', () => {
    const ctrl = new MultiCamSyncController();
    expect(ctrl.maybePreloadNext(200, ['/a.mp4'], 10)).toBe(false);
    expect(ctrl.maybePreloadNext(200, ['/a.mp4'], 4)).toBe(true);
    expect(ctrl.maybePreloadNext(200, ['/a.mp4'], 3)).toBe(false);
    ctrl.clearStandby();

    saveMirrorPrefs({ rear: true, interior: true });
    expect(loadMirrorPrefs()).toMatchObject({ rear: true, interior: true });
    expect(resolveVideoSrc(7, true)).toBe('/api/archive/clip/7/video?inline=1&proxy=1');
    expect(resolveVideoSrc(7, false)).toBe('/api/archive/clip/7/video?inline=1');
  });

  it('orders front first by default, supports promote/swap, and positions dual_pip cells as absolute', () => {
    const cap: ArchiveCaptureGroupDto = {
      key_ts: 1000,
      kind: 'normal',
      duration_s: 60,
      channels: ['rear', 'front', 'interior'],
      anomalies: [],
      slots: {
        rear: { id: 2, channel: 'rear', filename: 'r.mp4', size_bytes: 100, has_proxy: false, has_thumb: false, has_filmstrip: false, has_gpx: false },
        front: { id: 1, channel: 'front', filename: 'f.mp4', size_bytes: 100, has_proxy: false, has_thumb: false, has_filmstrip: false, has_gpx: false },
        interior: { id: 3, channel: 'interior', filename: 'i.mp4', size_bytes: 100, has_proxy: false, has_thumb: false, has_filmstrip: false, has_gpx: false },
      },
    };
    const defaultSorted = sortSlotsWithOverride(cap, DEFAULT_CHANNEL_ORDER);
    expect(defaultSorted.map((s) => s.channel)).toEqual(['front', 'rear', 'interior']);

    const promoted = promoteChannelToHero(DEFAULT_CHANNEL_ORDER, 'interior');
    expect(sortSlotsWithOverride(cap, promoted).map((s) => s.channel)).toEqual(['interior', 'front', 'rear']);

    const swapped = swapChannelSlots(DEFAULT_CHANNEL_ORDER, 'front', 'rear');
    expect(sortSlotsWithOverride(cap, swapped).map((s) => s.channel)).toEqual(['rear', 'front', 'interior']);

    const pipCell = collageCellClass('dual_pip', 1);
    expect(pipCell).toContain('absolute');
    expect(pipCell).not.toContain('relative');
  });

  it('stops ticking when pauseAll is called', async () => {
    const front = mockVideo(0);
    const rear = mockVideo(0);
    const ctrl = new MultiCamSyncController();
    ctrl.attach([
      { channel: 'front', video: front },
      { channel: 'rear', video: rear },
    ]);
    await ctrl.playAll();
    ctrl.pauseAll();
    expect(ctrl.isTicking).toBe(false);
    ctrl.detach();
  });
});
