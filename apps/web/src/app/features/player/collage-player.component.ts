import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  QueryList,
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
  nextCaptureUrls,
  restoreVideosAfterTierSwitch,
  sortSlotsWithOverride,
} from './collage-snapshot';
import { CollageToolbarComponent } from './collage-toolbar.component';
import { CollageTransportComponent } from './collage-transport.component';
import {
  MultiCamSyncController,
  loadMirrorPrefs,
  resolveVideoSrc,
  saveMirrorPrefs,
  type MirrorMap,
} from './multicam-sync';

@Component({
  selector: 'vs-collage-player',
  imports: [JourneyMapComponent, CollageCellOverlayComponent, CollageToolbarComponent, CollageTransportComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-3 flex flex-col gap-3">
      <vs-collage-toolbar
        [layout]="layout()"
        [activeTier]="activeTier()"
        [hasProxy]="hasAnyProxy()"
        [loupeOn]="loupeOn()"
        [primaryClipId]="primaryClipId()"
        [buildingProxy]="buildingProxy()"
        [day]="day()"
        [captureKeyTs]="capture()?.key_ts ?? null"
        (layoutChange)="layout.set($event)"
        (tierToggle)="toggleProxyTier()"
        (loupeToggle)="toggleLoupe()"
        (snapshot)="takeSnapshot()"
        (buildProxy)="buildProxy($event)"
      />

      @if (capture(); as cap) {
        <div class="relative rounded-lg overflow-hidden bg-black" [class]="gridClass()">
          @for (slot of visibleSlots(); track slot.channel; let i = $index) {
            <div
              class="relative overflow-hidden bg-black min-h-[160px]"
              [class]="cellClass(i)"
              (pointermove)="onPointerMove($event, slot.channel)"
              (pointerleave)="loupeChannel.set(null)"
              (click)="onCellClick(slot.channel, i)"
            >
              <video
                #videoEl
                [attr.data-channel]="slot.channel"
                [src]="slotSrc(slot)"
                [muted]="slot.channel !== masterChannel()"
                playsinline
                preload="metadata"
                class="w-full h-full object-contain"
                [style.transform]="videoTransform(slot.channel)"
                [style.filter]="videoFilter()"
                (timeupdate)="onVideoTime($event, slot.channel)"
                (ended)="slot.channel === masterChannel() ? onMasterEnded() : null"
              ></video>
              <vs-collage-cell-overlay
                [channel]="slot.channel"
                [mirrored]="!!mirrors()[slot.channel]"
                [showLoupe]="loupeOn() && loupeChannel() === slot.channel"
                [loupeX]="loupePos().x"
                [loupeY]="loupePos().y"
                (mirrorToggle)="toggleMirror(slot.channel)"
              />
            </div>
          }

          @if (layout() === 'quad_map') {
            <div class="min-h-[180px] bg-[var(--vs-surface)]">
              <vs-journey-map
                [journeys]="journeys()"
                [stops]="stops()"
                [anomalies]="anomalies()"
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

  readonly timeChanged = output<number>();
  readonly endedNext = output<void>();

  @ViewChildren('videoEl') videoEls?: QueryList<ElementRef<HTMLVideoElement>>;

  readonly layout = signal<CollageLayoutId>('hero_split');
  readonly mainOverride = signal<CameraChannel | null>(null);
  readonly mirrors = signal<MirrorMap>(loadMirrorPrefs());
  readonly playing = signal(false);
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
  private disposeMediaSession: (() => void) | null = null;

  readonly visibleSlots = computed(() => sortSlotsWithOverride(this.capture(), this.mainOverride()));

  readonly masterChannel = computed<CameraChannel>(() => {
    const slots = this.visibleSlots();
    return slots.find((s) => s.channel === 'front')?.channel ?? slots[0]?.channel ?? 'front';
  });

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
      if (key !== this.lastCaptureKey) {
        this.lastCaptureKey = key;
        this.lastTier = tier;
        this.currentTime.set(0);
        this.playing.set(false);
        this.sync.clearStandby();
        this.disposeMediaSession?.();
        this.disposeMediaSession = bindCaptureMediaSession(key, this.day(), this.primaryClipId(), {
          onPlay: () => void this.togglePlay(),
          onPause: () => {
            this.sync.pauseAll();
            this.playing.set(false);
          },
          onSeekOffset: (d) => this.seekToRelative(Math.max(0, this.currentTime() + d)),
          onNext: () => this.endedNext.emit(),
        });
        setTimeout(() => this.attachHandles(), 0);
        return;
      }
      if (tier !== this.lastTier) {
        this.lastTier = tier;
        this.preservePositionAcrossTierSwitch();
      }
    });
  }

  ngOnDestroy(): void {
    this.disposeMediaSession?.();
    this.sync.detach();
    this.sync.clearStandby();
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
  }

  private preservePositionAcrossTierSwitch(): void {
    const savedTime = this.currentTime();
    const wasPlaying = this.playing();
    setTimeout(() => {
      this.attachHandles();
      const els = this.videoEls?.toArray().map((r) => r.nativeElement) ?? [];
      restoreVideosAfterTierSwitch(els, () => {
        this.sync.seekAll(savedTime);
        if (wasPlaying) void this.sync.playAll();
      });
    }, 0);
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
    if (this.layout() === 'dual_pip' && index > 0) this.mainOverride.set(ch);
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

  async togglePlay(): Promise<void> {
    this.attachHandles();
    if (this.playing()) {
      this.sync.pauseAll();
      this.playing.set(false);
    } else {
      await this.sync.playAll();
      this.playing.set(true);
    }
  }

  changeRate(r: number): void {
    this.rate.set(r);
    this.sync.setBaseRate(r);
  }

  stepFrame(dir: -1 | 1): void {
    this.sync.pauseAll();
    this.playing.set(false);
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
    this.playing.set(false);
    this.endedNext.emit();
  }

  takeSnapshot(): void {
    const els = this.videoEls?.toArray().map((r) => r.nativeElement) ?? [];
    downloadCollageSnapshot(els, this.mirrors(), this.day(), this.absoluteTs());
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
