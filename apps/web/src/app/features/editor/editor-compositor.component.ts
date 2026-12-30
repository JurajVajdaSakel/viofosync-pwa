import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  QueryList,
  ViewChildren,
  computed,
  effect,
  input,
  output,
} from '@angular/core';
import {
  findActiveBlurBoxesAt,
  type ArchiveCaptureGroupDto,
  type ArchiveClipSlotDto,
  type ArchiveJourneyDto,
  type BlurBox,
  type CameraChannel,
  type HudBurnInOptions,
  type TimelineSegment,
} from '@viofosync/shared';
import { JourneyMapComponent } from '../archive/journey-map.component';
import { COLLAGE_GRID_CLASSES, restoreVideosAfterTierSwitch } from '../player/collage-snapshot';
import { MultiCamSyncController, releaseVideoElements, resolveVideoSrc } from '../player/multicam-sync';
import { EditorBlurOverlayComponent } from './editor-blur-overlay.component';
import { EditorHudOverlayComponent } from './editor-hud-overlay.component';
import { compositorCellClass, orderSlotsForSegment } from './editor-timeline-helpers';

@Component({
  selector: 'vs-editor-compositor',
  imports: [EditorBlurOverlayComponent, EditorHudOverlayComponent, JourneyMapComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="relative w-full h-full min-h-[300px] bg-black rounded-lg overflow-hidden">
      @if (capture(); as cap) {
        <div class="relative w-full h-full" [class]="gridClass()">
          @for (slot of orderedSlots(); track slot.channel; let i = $index) {
            <div
              data-blur-stage
              class="overflow-hidden bg-black min-h-[140px]"
              [class]="cellClass(i)"
              [style.width.%]="isPipInset(i) ? pipScalePct() : null"
              [style.opacity]="isPipInset(i) ? pipOpacity() : 1"
            >
              <video
                #videoEl
                [attr.data-channel]="slot.channel"
                [src]="videoSrc(slot)"
                [muted]="isSlotMuted(slot.channel)"
                playsinline
                preload="metadata"
                class="w-full h-full object-contain"
                (timeupdate)="onVideoTime($event, slot.channel)"
                (ended)="slot.channel === masterChannel() ? ended.emit() : null"
              ></video>
              <span class="absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white uppercase">
                {{ slot.channel }}
              </span>
              <vs-editor-blur-overlay
                [boxes]="blurBoxesFor(slot.channel)"
                (boxUpdated)="blurBoxUpdated.emit($event)"
              />
            </div>
          }
          @if (activeSegment()?.layout === 'quad_map') {
            <div class="min-h-[140px] bg-[var(--vs-surface)]">
              <vs-journey-map
                [journeys]="journeys()"
                [currentTs]="playheadTs()"
              />
            </div>
          }
        </div>
        <vs-editor-hud-overlay
          [hud]="hud()"
          [journeys]="journeys()"
          [playheadTs]="playheadTs()"
        />
      } @else {
        <div class="h-full flex items-center justify-center text-sm text-[var(--vs-muted)] p-6">
          Select an archived day to launch the live compositor.
        </div>
      }
    </div>
  `,
})
export class EditorCompositorComponent implements OnDestroy {
  private readonly sync = new MultiCamSyncController();

  readonly capture = input<ArchiveCaptureGroupDto | null>(null);
  readonly activeSegment = input<TimelineSegment | null>(null);
  readonly blurBoxes = input<readonly BlurBox[]>([]);
  readonly hud = input.required<HudBurnInOptions>();
  readonly journeys = input<readonly ArchiveJourneyDto[]>([]);
  readonly playheadTs = input(0);
  readonly playing = input(false);
  readonly rate = input(1);

  readonly timeChanged = output<number>();
  readonly ended = output<void>();
  readonly blurBoxUpdated = output<BlurBox>();

  @ViewChildren('videoEl') videoEls?: QueryList<ElementRef<HTMLVideoElement>>;

  private lastAttachSig = '';
  private lastCaptureKey: number | null = null;
  private lastTimeEmitMs = 0;
  private attachTimer: ReturnType<typeof setTimeout> | null = null;
  private cancelPendingReady: (() => void) | null = null;

  readonly orderedSlots = computed<ArchiveClipSlotDto[]>(() =>
    orderSlotsForSegment(this.capture(), this.activeSegment()),
  );

  readonly masterChannel = computed<CameraChannel>(() => this.orderedSlots()[0]?.channel ?? 'front');
  readonly pipScalePct = computed(() => Math.round((this.activeSegment()?.pipScale ?? 0.26) * 100));
  readonly pipOpacity = computed(() => this.activeSegment()?.pipOpacity ?? 1);

  constructor() {
    effect(() => {
      const cap = this.capture();
      const key = cap?.key_ts ?? null;
      const sig = `${key ?? 'none'}:${this.masterChannel()}`;
      if (sig !== this.lastAttachSig) {
        const keyChanged = key !== this.lastCaptureKey;
        this.lastAttachSig = sig;
        this.lastCaptureKey = key;
        this.cancelPendingAttach();
        if (keyChanged) {
          this.lastTimeEmitMs = 0;
          this.sync.detach();
          for (const v of this.getVideos()) {
            try {
              v.pause();
            } catch {
              // Ignore detached element
            }
          }
        }
        this.attachTimer = setTimeout(() => {
          this.attachTimer = null;
          this.attachAndSeek();
        }, 0);
      }
    });
    effect(() => {
      const active = this.playing();
      if (active) void this.sync.playAll();
      else this.sync.pauseAll();
    });
    effect(() => {
      this.sync.setBaseRate(this.rate());
    });
  }

  private cancelPendingAttach(): void {
    if (this.attachTimer !== null) {
      clearTimeout(this.attachTimer);
      this.attachTimer = null;
    }
    this.cancelPendingReady?.();
    this.cancelPendingReady = null;
  }

  ngOnDestroy(): void {
    this.cancelPendingAttach();
    this.sync.detach();
    releaseVideoElements(this.getVideos());
  }

  private getVideos(): HTMLVideoElement[] {
    return this.videoEls?.toArray().map((r) => r.nativeElement) ?? [];
  }

  seekToOffset(offsetS: number): void {
    this.lastTimeEmitMs = 0;
    this.sync.seekAll(Math.max(0, offsetS));
  }

  gridClass(): string {
    return COLLAGE_GRID_CLASSES[this.activeSegment()?.layout ?? 'hero_split'];
  }

  isPipInset(index: number): boolean {
    return this.activeSegment()?.layout === 'dual_pip' && index > 0;
  }

  cellClass(index: number): string {
    return compositorCellClass(this.activeSegment(), index);
  }

  videoSrc(slot: ArchiveClipSlotDto): string {
    return resolveVideoSrc(slot.id, slot.has_proxy);
  }

  isSlotMuted(ch: CameraChannel): boolean {
    return Boolean(this.activeSegment()?.muted) || ch !== this.masterChannel();
  }

  blurBoxesFor(ch: CameraChannel): BlurBox[] {
    return findActiveBlurBoxesAt(this.blurBoxes(), this.playheadTs(), ch);
  }

  onVideoTime(ev: Event, ch: CameraChannel): void {
    if (ch !== this.masterChannel()) return;
    const now = performance.now();
    if (now - this.lastTimeEmitMs < 100) return;
    this.lastTimeEmitMs = now;
    const cap = this.capture();
    if (!cap) return;
    const v = ev.target as HTMLVideoElement;
    this.timeChanged.emit(cap.key_ts + v.currentTime);
  }

  private attachAndSeek(): void {
    const videos = this.getVideos();
    const handles = videos
      .map((video) => {
        const ch = video.getAttribute('data-channel') as CameraChannel | null;
        return ch ? { channel: ch, video } : null;
      })
      .filter((h): h is NonNullable<typeof h> => Boolean(h));
    this.sync.attach(handles, this.masterChannel());
    const cap = this.capture();
    const targetOffset = cap ? Math.max(0, this.playheadTs() - cap.key_ts) : 0;
    const shouldPlay = this.playing();
    this.cancelPendingReady?.();
    this.cancelPendingReady = restoreVideosAfterTierSwitch(
      videos,
      () => {
        this.cancelPendingReady = null;
        if (cap) this.sync.seekAll(targetOffset);
        if (shouldPlay) void this.sync.playAll();
      },
      { minReadyState: shouldPlay ? 3 : 1, timeoutMs: 1500 },
    );
  }
}
