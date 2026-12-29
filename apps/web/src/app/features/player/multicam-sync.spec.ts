import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHANNEL_ORDER,
  collageCellClass,
  promoteChannelToHero,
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

function mockVideo(initialTime = 0): HTMLVideoElement {
  const listeners = new Map<string, Set<() => void>>();
  const el = {
    currentTime: initialTime,
    playbackRate: 1,
    readyState: 4,
    paused: true,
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
      for (const fn of listeners.get(ev) ?? []) fn();
    },
  };
  return el as unknown as HTMLVideoElement;
}

describe('MultiCamSyncController', () => {
  it('steers small drift via playbackRate and hard-seeks large drift', () => {
    const front = mockVideo(10.0);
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
    expect(rear.playbackRate).toBeGreaterThanOrEqual(0.97);
    expect(tele.currentTime).toBe(10.0);
    ctrl.detach();
  });

  it('pauses healthy peers on waiting and resumes together on canplay', async () => {
    const front = mockVideo(0) as HTMLVideoElement & { emit: (e: string) => void };
    const rear = mockVideo(0) as HTMLVideoElement & { emit: (e: string) => void };
    const ctrl = new MultiCamSyncController();
    ctrl.attach([
      { channel: 'front', video: front },
      { channel: 'rear', video: rear },
    ]);
    await ctrl.playAll();
    expect(front.paused).toBe(false);
    expect(rear.paused).toBe(false);

    rear.emit('waiting');
    expect(ctrl.isBufferingLocked).toBe(true);
    expect(front.paused).toBe(true);

    rear.emit('canplay');
    expect(ctrl.isBufferingLocked).toBe(false);
    expect(front.paused).toBe(false);
    ctrl.detach();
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
