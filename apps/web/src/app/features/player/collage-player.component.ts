import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  QueryList,
  ViewChild,
  ViewChildren,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  type ArchiveCaptureGroupDto,
  type ArchiveClipSlotDto,
  type ArchiveJourneyDto,
  type ArchiveStopDto,
  type CameraChannel,
  type ClipAnomalyDto,
  type CollageLayoutId,
} from '@viofosync/shared';
import { bindCaptureMediaSession } from '../../core/pwa-media';
import { JourneyMapComponent } from '../archive/journey-map.component';
import { CollageCellOverlayComponent } from './collage-cell-overlay.component';
import {
  COLLAGE_GRID_CLASSES,
  collageCellClass,
  downloadCollageSnapshot,
  loadChannelOrder,
  nextCaptureUrls,
  promoteChannelToHero,
  restoreVideosAfterTierSwitch,
  saveChannelOrder,
  sortSlotsWithOverride,
  swapChannelSlots,
} from './collage-snapshot';
import { CollageToolbarComponent } from './collage-toolbar.component';
import { CollageTransportComponent } from './collage-transport.component';
import {
  MultiCamSyncController,
  loadMirrorPrefs,
  releaseVideoElements,
  resolveVideoSrc,
  saveMirrorPrefs,
  type MirrorMap,
} from './multicam-sync';

@Component({
  selector: 'vs-collage-player',
  imports: [JourneyMapComponent, CollageCellOverlayComponent, CollageToolbarComponent, CollageTransportComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      #stageContainer
      class="vs-card p-3 flex flex-col gap-3"
      [class]="isFullscreen() ? 'fixed inset-0 z-50 rounded-none bg-black overflow-auto justify-between' : ''"
    >
      <vs-collage-toolbar
        [layout]="layout()"
        [activeTier]="activeTier()"
        [hasProxy]="hasAnyProxy()"
        [loupeOn]="loupeOn()"
        [fullscreen]="isFullscreen()"
        [primaryClipId]="primaryClipId()"
        [buildingProxy]="buildingProxy()"
        [day]="day()"
        [captureKeyTs]="capture()?.key_ts ?? null"
        (layoutChange)="onLayoutChange($event)"
        (tierToggle)="toggleProxyTier()"
        (loupeToggle)="toggleLoupe()"
        (snapshot)="takeSnapshot()"
        (fullscreenToggle)="toggleFullscreen()"
        (buildProxy)="buildProxy($event)"
      />

      @if (capture(); as cap) {
        <div
          class="relative rounded-lg overflow-hidden bg-black"
          [class]="soloChannel() ? 'w-full aspect-video' : gridClass()"
        >
          @for (slot of renderedSlots(); track slot.channel; let i = $index) {
            <div
              class="overflow-hidden bg-black"
              [class]="soloChannel() ? 'relative w-full h-full' : cellClass(i)"
              (pointermove)="onPointerMove($event, slot.channel)"
              (pointerleave)="loupeChannel.set(null)"
              (click)="onCellClick(slot.channel, i)"
            >
              <video
                #videoEl
                [attr.data-channel]="slot.channel"
                [src]="slotSrc(slot)"
                [muted]="muted() || slot.channel !== masterChannel()"
                playsinline
                preload="metadata"
                class="w-full h-full object-contain"
                [style.transform]="videoTransform(slot.channel)"
                [style.filter]="videoFilter()"
                (play)="onMasterPlaybackEvent(slot.channel, true)"
                (pause)="onMasterPlaybackEvent(slot.channel, false)"
                (timeupdate)="onVideoTime($event, slot.channel)"
                (ended)="slot.channel === masterChannel() ? onMasterEnded() : null"
              ></video>
              <vs-collage-cell-overlay
                [channel]="slot.channel"
                [slotIndex]="i"
                [canSwap]="visibleSlots().length > 1"
                [solo]="soloChannel() === slot.channel"
                [mirrored]="!!mirrors()[slot.channel]"
                [showLoupe]="loupeOn() && loupeChannel() === slot.channel"
                [loupeX]="loupePos().x"
                [loupeY]="loupePos().y"
                (mirrorToggle)="toggleMirror(slot.channel)"
                (makeHero)="setHero(slot.channel)"
                (swapNext)="swapWithNext(i)"
                (soloToggle)="toggleSolo(slot.channel)"
              />
            </div>
          }

          @if (buffering()) {
            <div class="pointer-events-none absolute top-2 right-2 z-40 rounded-md bg-slate-950/80 px-2 py-0.5 text-[11px] font-medium text-sky-300 border border-sky-400/40 shadow">
              Buffering…
            </div>
          }
          @if (layout() === 'quad_map' && !soloChannel()) {
            <div class="relative min-h-[180px] bg-[var(--vs-surface)]">
              <vs-journey-map
                [journeys]="journeys()"
                [stops]="stops()"
                [anomalies]="anomalies()"
                [selectedJourneyIndex]="selectedJourneyIndex()"
                [currentTs]="absoluteTs()"
                (seekTimestamp)="seekToAbsoluteTs($event)"
              />
            </div>
          }
        </div>

        <vs-collage-transport
          [clipId]="primaryClipId()"
          [captureKeyTs]="cap.key_ts"
          [anomalies]="cap.anomalies"
          [currentTime]="currentTime()"
          [duration]="duration()"
          [playing]="playing()"
          [rate]="rate()"
          [(contrast)]="contrast"
          [(brightness)]="brightness"
          (togglePlay)="togglePlay()"
          (stepFrame)="stepFrame($event)"
          (seek)="seekToRelative($event)"
          (rateChange)="changeRate($event)"
        />
      } @else {
        <div class="p-10 text-center text-sm text-[var(--vs-muted)]">Select a capture group to start 3-channel playback.</div>
      }
    </div>
  `,
})
export class CollagePlayerComponent implements OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly sync = new MultiCamSyncController();

  readonly day = input<string | null>(null);
  readonly capture = input<ArchiveCaptureGroupDto | null>(null);
  readonly nextCapture = input<ArchiveCaptureGroupDto | null>(null);
  readonly journeys = input<readonly ArchiveJourneyDto[]>([]);
  readonly stops = input<readonly ArchiveStopDto[]>([]);
  readonly anomalies = input<readonly ClipAnomalyDto[]>([]);
  readonly selectedJourneyIndex = input<number | null>(null);
  readonly playTrigger = input<number>(0);

  readonly timeChanged = output<number>();
  readonly endedNext = output<void>();

  @ViewChild('stageContainer') stageContainer?: ElementRef<HTMLDivElement>;
  @ViewChildren('videoEl') videoEls?: QueryList<ElementRef<HTMLVideoElement>>;

  readonly layout = signal<CollageLayoutId>('hero_split');
  readonly channelOrder = signal<CameraChannel[]>(loadChannelOrder());
  readonly soloChannel = signal<CameraChannel | null>(null);
  readonly isFullscreen = signal(false);
  readonly mirrors = signal<MirrorMap>(loadMirrorPrefs());
  readonly playing = signal(false);
  readonly muted = signal(false);
  readonly buffering = signal(false);
  readonly currentTime = signal(0);
  readonly rate = signal(1);
  readonly loupeOn = signal(false);
  readonly loupeChannel = signal<CameraChannel | null>(null);
  readonly loupePos = signal({ x: 0, y: 0 });
  readonly contrast = signal(1);
  readonly brightness = signal(1);
  readonly buildingProxy = signal(false);
  readonly useProxy = signal(true);
  readonly proxyBuiltIds = signal<ReadonlySet<number>>(new Set());

  private lastCaptureKey: number | null = null;
  private lastTier: 'proxy' | 'original' = 'original';
  private lastPlayTrigger = 0;
  private pendingAutoPlay = false;
  private handlesAttached = false;
  private disposeMediaSession: (() => void) | null = null;
  private cancelPendingReady: (() => void) | null = null;
  private switchTimer: ReturnType<typeof setTimeout> | null = null;

  readonly visibleSlots = computed(() => sortSlotsWithOverride(this.capture(), this.channelOrder()));
  readonly renderedSlots = computed(() => {
    const solo = this.soloChannel();
    const list = this.visibleSlots();
    return solo ? list.filter((s) => s.channel === solo) : list;
  });
  readonly masterChannel = computed<CameraChannel>(() => this.renderedSlots()[0]?.channel ?? 'front');
  readonly primaryClipId = computed(() => this.capture()?.slots[this.masterChannel()]?.id ?? null);
  readonly duration = computed(() => this.capture()?.duration_s ?? 60);
  readonly hasAnyProxy = computed(() => {
    const built = this.proxyBuiltIds();
    return this.visibleSlots().some((s) => s.has_proxy || built.has(s.id));
  });
  readonly activeTier = computed<'proxy' | 'original'>(() =>
    this.hasAnyProxy() && this.useProxy() && !this.loupeOn() ? 'proxy' : 'original',
  );
  readonly absoluteTs = computed(() => {
    const cap = this.capture();
    return cap ? cap.key_ts + Math.floor(this.currentTime()) : null;
  });
  readonly videoFilter = computed(() => `contrast(${this.contrast()}) brightness(${this.brightness()})`);

  constructor() {
    effect(() => {
      const key = this.capture()?.key_ts ?? null;
      const tier = this.activeTier();
      const trig = this.playTrigger();
      if (trig > this.lastPlayTrigger) {
        this.lastPlayTrigger = trig;
        this.pendingAutoPlay = true;
        if (key === this.lastCaptureKey && key !== null) {
          this.startPlaybackWhenReady();
        }
      }
      if (key !== this.lastCaptureKey) {
        this.handleCaptureSwitch(key, tier);
        return;
      }
      if (tier !== this.lastTier) {
        this.lastTier = tier;
        this.preservePositionAcrossTierSwitch();
      }
    });
  }

  @HostListener('document:fullscreenchange')
  onFullscreenChange(): void {
    this.isFullscreen.set(Boolean(document.fullscreenElement));
  }

  @HostListener('window:keydown', ['$event'])
  onKeyDown(ev: KeyboardEvent): void {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const target = ev.target as HTMLElement | null;
    const tag = target?.tagName?.toUpperCase();
    if (target?.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A') {
      return;
    }
    if (ev.key === 'f' || ev.key === 'F') {
      ev.preventDefault();
      void this.toggleFullscreen();
      return;
    }
    if (!this.capture()) return;
    if (ev.key === ' ') {
      ev.preventDefault();
      void this.togglePlay();
    } else if (ev.key === 'm' || ev.key === 'M') {
      ev.preventDefault();
      this.muted.update((v) => !v);
    } else if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      this.seekToRelative(Math.max(0, this.currentTime() - (ev.shiftKey ? 15 : 5)));
    } else if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      this.seekToRelative(Math.min(this.duration(), this.currentTime() + (ev.shiftKey ? 15 : 5)));
    } else if (ev.key === ',') {
      ev.preventDefault();
      this.stepFrame(-1);
    } else if (ev.key === '.') {
      ev.preventDefault();
      this.stepFrame(1);
    } else if (ev.key === '1' || ev.key === '2' || ev.key === '3') {
      const slot = this.visibleSlots()[Number(ev.key) - 1];
      if (slot && !this.soloChannel()) {
        ev.preventDefault();
        this.setHero(slot.channel);
      }
    }
  }

  ngOnDestroy(): void {
    this.cancelPendingStartup();
    this.disposeMediaSession?.();
    this.sync.detach();
    this.sync.clearStandby();
    releaseVideoElements(this.getVideos());
  }

  private cancelPendingStartup(): void {
    if (this.switchTimer !== null) {
      clearTimeout(this.switchTimer);
      this.switchTimer = null;
    }
    this.cancelPendingReady?.();
    this.cancelPendingReady = null;
    this.buffering.set(false);
  }

  private getVideos(): HTMLVideoElement[] {
    return this.videoEls?.toArray().map((r) => r.nativeElement) ?? [];
  }

  private handleCaptureSwitch(key: number | null, tier: 'proxy' | 'original'): void {
    const shouldResume = this.pendingAutoPlay;
    this.pendingAutoPlay = false;
    this.lastCaptureKey = key;
    this.lastTier = tier;
    this.handlesAttached = false;
    this.currentTime.set(0);
    if (!shouldResume) this.playing.set(false);
    this.cancelPendingStartup();
    this.sync.detach();
    this.sync.clearStandby();
    for (const v of this.getVideos()) {
      try {
        v.pause();
      } catch {
        // Ignore detached element
      }
    }
    this.disposeMediaSession?.();
    this.disposeMediaSession = bindCaptureMediaSession(key, this.day(), this.primaryClipId(), {
      onPlay: () => void this.togglePlay(),
      onPause: () => this.pausePlayback(),
      onSeekOffset: (d) => this.seekToRelative(Math.max(0, this.currentTime() + d)),
      onNext: () => this.endedNext.emit(),
    });
    if (key !== null) {
      this.switchTimer = setTimeout(() => {
        this.switchTimer = null;
        if (shouldResume) this.startPlaybackWhenReady();
        else this.attachHandles();
      }, 0);
    }
  }

  private startPlaybackWhenReady(): void {
    this.cancelPendingStartup();
    this.buffering.set(true);
    this.playing.set(true);
    this.pendingAutoPlay = false;
    const els = this.getVideos();
    this.cancelPendingReady = restoreVideosAfterTierSwitch(
      els,
      () => {
        this.cancelPendingReady = null;
        this.buffering.set(false);
        this.attachHandles();
        void this.sync.playAll();
      },
      { minReadyState: 3, timeoutMs: 1500 },
    );
  }

  private attachHandles(): void {
    const els = this.videoEls?.toArray() ?? [];
    const handles = els
      .map((ref) => {
        const ch = ref.nativeElement.getAttribute('data-channel') as CameraChannel | null;
        return ch ? { channel: ch, video: ref.nativeElement } : null;
      })
      .filter((h): h is NonNullable<typeof h> => Boolean(h));
    this.sync.attach(handles, this.masterChannel());
    this.handlesAttached = handles.length > 0;
  }

  private preservePositionAcrossTierSwitch(): void {
    const savedTime = this.currentTime();
    const wasPlaying = this.playing();
    this.cancelPendingStartup();
    this.switchTimer = setTimeout(() => {
      this.switchTimer = null;
      this.attachHandles();
      this.cancelPendingReady = restoreVideosAfterTierSwitch(
        this.getVideos(),
        () => {
          this.cancelPendingReady = null;
          this.sync.seekAll(savedTime);
          if (wasPlaying) void this.sync.playAll();
        },
        { minReadyState: wasPlaying ? 3 : 1, timeoutMs: 2000 },
      );
    }, 0);
  }

  scrollIntoView(): void {
    this.stageContainer?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  onLayoutChange(next: CollageLayoutId): void {
    this.soloChannel.set(null);
    this.layout.set(next);
  }

  setHero(ch: CameraChannel): void {
    const next = promoteChannelToHero(this.channelOrder(), ch);
    this.channelOrder.set(next);
    saveChannelOrder(next);
    this.preservePositionAcrossTierSwitch();
  }

  swapWithNext(index: number): void {
    const slots = this.visibleSlots();
    if (slots.length < 2) return;
    const nextIdx = (index + 1) % slots.length;
    const next = swapChannelSlots(this.channelOrder(), slots[index].channel, slots[nextIdx].channel);
    this.channelOrder.set(next);
    saveChannelOrder(next);
    this.preservePositionAcrossTierSwitch();
  }

  toggleSolo(ch: CameraChannel): void {
    this.soloChannel.update((cur) => (cur === ch ? null : ch));
    this.preservePositionAcrossTierSwitch();
  }

  async toggleFullscreen(): Promise<void> {
    const el = this.stageContainer?.nativeElement;
    if (!el) return;
    if (document.fullscreenElement) await document.exitFullscreen();
    else await el.requestFullscreen?.();
  }

  slotSrc(slot: ArchiveClipSlotDto): string {
    const slotHasProxy = slot.has_proxy || this.proxyBuiltIds().has(slot.id);
    return resolveVideoSrc(slot.id, this.activeTier() === 'proxy' && slotHasProxy);
  }

  gridClass(): string {
    return COLLAGE_GRID_CLASSES[this.layout()];
  }

  cellClass(index: number): string {
    return collageCellClass(this.layout(), index);
  }

  videoTransform(ch: CameraChannel): string {
    const parts: string[] = [];
    if (this.mirrors()[ch]) parts.push('scaleX(-1)');
    if (this.loupeOn() && this.loupeChannel() === ch) parts.push('scale(2.5)');
    return parts.join(' ');
  }

  toggleMirror(ch: CameraChannel): void {
    this.mirrors.update((prev) => {
      const next = { ...prev, [ch]: !prev[ch] };
      saveMirrorPrefs(next);
      return next;
    });
  }

  onCellClick(ch: CameraChannel, index: number): void {
    if (index > 0 && !this.soloChannel()) this.setHero(ch);
  }

  toggleProxyTier(): void {
    this.useProxy.update((v) => !v);
  }

  toggleLoupe(): void {
    this.loupeOn.update((v) => !v);
  }

  onPointerMove(ev: PointerEvent, ch: CameraChannel): void {
    if (!this.loupeOn()) return;
    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    this.loupeChannel.set(ch);
    this.loupePos.set({ x: ev.clientX - rect.left, y: ev.clientY - rect.top });
  }

  onMasterPlaybackEvent(ch: CameraChannel, isPlaying: boolean): void {
    if (ch !== this.masterChannel() || this.sync.isBufferingLocked) return;
    if (!isPlaying && this.pendingAutoPlay) return;
    this.playing.set(isPlaying);
  }

  pausePlayback(): void {
    this.pendingAutoPlay = false;
    this.cancelPendingStartup();
    this.sync.pauseAll();
    this.playing.set(false);
  }

  async togglePlay(): Promise<void> {
    if (!this.handlesAttached) this.attachHandles();
    if (this.playing()) this.pausePlayback();
    else {
      this.playing.set(true);
      await this.sync.playAll();
    }
  }

  changeRate(r: number): void {
    this.rate.set(r);
    this.sync.setBaseRate(r);
  }

  stepFrame(dir: -1 | 1): void {
    this.pausePlayback();
    this.seekToRelative(Math.max(0, this.currentTime() + dir * (1 / 30)));
  }

  seekToRelative(target: number): void {
    this.currentTime.set(target);
    this.sync.seekAll(target);
  }

  seekToAbsoluteTs(ts: number): void {
    const cap = this.capture();
    if (!cap) return;
    this.seekToRelative(Math.max(0, Math.min(this.duration(), ts - cap.key_ts)));
  }

  onVideoTime(ev: Event, ch: CameraChannel): void {
    if (ch !== this.masterChannel()) return;
    const v = ev.target as HTMLVideoElement;
    this.currentTime.set(v.currentTime);
    const abs = this.absoluteTs();
    if (abs !== null) this.timeChanged.emit(abs);
    const next = this.nextCapture();
    if (next) {
      this.sync.maybePreloadNext(
        next.key_ts,
        nextCaptureUrls(next, this.proxyBuiltIds()),
        Math.max(0, this.duration() - v.currentTime),
      );
    }
  }

  onMasterEnded(): void {
    if (this.nextCapture() && this.playing()) {
      this.pendingAutoPlay = true;
      this.endedNext.emit();
      return;
    }
    this.pendingAutoPlay = false;
    this.playing.set(false);
    this.endedNext.emit();
  }

  takeSnapshot(): void {
    downloadCollageSnapshot(this.getVideos(), this.mirrors(), this.day(), this.absoluteTs());
  }

  async buildProxy(clipId: number): Promise<void> {
    this.buildingProxy.set(true);
    try {
      const res = await firstValueFrom(
        this.http.post<{ ok: boolean; has_proxy: boolean }>(`/api/archive/clip/${clipId}/proxy`, {}),
      );
      if (res.has_proxy) {
        this.proxyBuiltIds.update((prev) => new Set([...prev, clipId]));
        this.useProxy.set(true);
      }
    } finally {
      this.buildingProxy.set(false);
    }
  }
}
