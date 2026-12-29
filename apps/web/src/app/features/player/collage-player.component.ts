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
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { TagModule } from 'primeng/tag';
import type {
  ArchiveCaptureGroupDto,
  ArchiveJourneyDto,
  ArchiveStopDto,
  CameraChannel,
  ClipAnomalyDto,
  CollageLayoutId,
} from '@viofosync/shared';
import { JourneyMapComponent } from '../archive/journey-map.component';
import {
  COLLAGE_GRID_CLASSES,
  collageCellClass,
  downloadCollageSnapshot,
} from './collage-snapshot';
import { CollageTransportComponent } from './collage-transport.component';
import {
  MultiCamSyncController,
  loadMirrorPrefs,
  resolveVideoSrc,
  saveMirrorPrefs,
  type MirrorMap,
} from './multicam-sync';

const LAYOUT_OPTIONS: ReadonlyArray<{ id: CollageLayoutId; label: string; icon: string }> = [
  { id: 'hero_split', label: 'Hero + Split', icon: 'pi pi-th-large' },
  { id: 'cinema_asymmetric', label: 'Cinema', icon: 'pi pi-table' },
  { id: 'quad_map', label: 'Quad + Map', icon: 'pi pi-map' },
  { id: 'dual_pip', label: 'Dual PiP', icon: 'pi pi-clone' },
  { id: 'vertical_9_16', label: '9:16 Stack', icon: 'pi pi-mobile' },
];

@Component({
  selector: 'vs-collage-player',
  imports: [RouterLink, ButtonModule, TagModule, JourneyMapComponent, CollageTransportComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-3 flex flex-col gap-3">
      <!-- Layout & control toolbar -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1">
          @for (opt of layoutOptions; track opt.id) {
            <p-button
              [label]="opt.label"
              [icon]="opt.icon"
              size="small"
              [severity]="layout() === opt.id ? 'primary' : 'secondary'"
              (onClick)="layout.set(opt.id)"
            />
          }
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <p-tag [severity]="activeTier() === 'proxy' ? 'info' : 'success'" [value]="activeTier() === 'proxy' ? '540p Proxy' : '4K Original'" />
          <p-button
            [label]="loupeOn() ? 'Loupe On' : 'Loupe 4x'"
            icon="pi pi-search-plus"
            size="small"
            [severity]="loupeOn() ? 'primary' : 'secondary'"
            (onClick)="toggleLoupe()"
          />
          <p-button label="Snapshot" icon="pi pi-camera" size="small" severity="secondary" (onClick)="takeSnapshot()" />
          @if (primaryClipId(); as pid) {
            <p-button label="Build Proxy" size="small" severity="secondary" [loading]="buildingProxy()" (onClick)="buildProxy(pid)" />
            <a
              routerLink="/editor"
              [queryParams]="{ day: day(), ts: capture()?.key_ts }"
              class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--vs-border)] text-xs hover:bg-[var(--vs-surface-alt)]"
            >
              <i class="pi pi-sliders-h"></i>
              <span>Edit</span>
            </a>
          }
        </div>
      </div>

      <!-- Collage stage -->
      @if (capture(); as cap) {
        <div class="relative rounded-lg overflow-hidden bg-black" [class]="gridClass()">
          @for (slot of visibleSlots(); track slot.channel; let i = $index) {
            <div
              class="relative overflow-hidden bg-black min-h-[160px]"
              [class]="cellClass(i, slot.channel)"
              (pointermove)="onPointerMove($event, slot.channel)"
              (pointerleave)="loupeChannel.set(null)"
              (click)="layout() === 'dual_pip' && i > 0 ? promoteChannel(slot.channel) : null"
            >
              <video
                #videoEl
                [attr.data-channel]="slot.channel"
                [src]="slotSrc(slot.id)"
                [muted]="slot.channel !== masterChannel()"
                playsinline
                preload="metadata"
                class="w-full h-full object-contain"
                [style.transform]="videoTransform(slot.channel)"
                [style.filter]="videoFilter()"
                (timeupdate)="slot.channel === masterChannel() ? onMasterTime($event) : null"
                (ended)="slot.channel === masterChannel() ? onMasterEnded() : null"
              ></video>
              <div class="absolute top-2 left-2 flex items-center gap-1">
                <span class="px-1.5 py-0.5 rounded bg-black/70 text-white text-[10px] font-medium uppercase">
                  {{ slot.channel }}
                </span>
                <button
                  type="button"
                  (click)="$event.stopPropagation(); toggleMirror(slot.channel)"
                  class="px-1.5 py-0.5 rounded text-[10px] cursor-pointer"
                  [class]="mirrors()[slot.channel] ? 'bg-sky-500 text-white' : 'bg-black/60 text-white/80 hover:bg-black/80'"
                  [attr.aria-label]="'Mirror ' + slot.channel"
                >
                  Flip
                </button>
              </div>
              @if (loupeOn() && loupeChannel() === slot.channel) {
                <div
                  class="pointer-events-none absolute w-28 h-28 rounded-full border-2 border-sky-400 shadow-lg"
                  [style.left.px]="loupePos().x - 56"
                  [style.top.px]="loupePos().y - 56"
                ></div>
              }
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

  readonly layoutOptions = LAYOUT_OPTIONS;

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

  readonly visibleSlots = computed(() => {
    const cap = this.capture();
    if (!cap) return [];
    const list = Object.values(cap.slots).filter((s): s is NonNullable<typeof s> => Boolean(s));
    const override = this.mainOverride();
    if (override) {
      const idx = list.findIndex((s) => s.channel === override);
      if (idx > 0) {
        const [picked] = list.splice(idx, 1);
        list.unshift(picked);
      }
    }
    return list;
  });

  readonly masterChannel = computed<CameraChannel>(() => {
    const slots = this.visibleSlots();
    return slots.find((s) => s.channel === 'front')?.channel ?? slots[0]?.channel ?? 'front';
  });

  readonly primaryClipId = computed(() => this.capture()?.slots[this.masterChannel()]?.id ?? null);
  readonly duration = computed(() => this.capture()?.duration_s ?? 60);
  readonly activeTier = computed<'proxy' | 'original'>(() => {
    const hasProxy = this.visibleSlots().some((s) => s.has_proxy);
    return hasProxy && this.useProxy() && !this.loupeOn() && this.playing() ? 'proxy' : 'original';
  });
  readonly absoluteTs = computed(() => {
    const cap = this.capture();
    return cap ? cap.key_ts + Math.floor(this.currentTime()) : null;
  });
  readonly videoFilter = computed(() => `contrast(${this.contrast()}) brightness(${this.brightness()})`);

  constructor() {
    effect(() => {
      this.capture();
      this.currentTime.set(0);
      this.playing.set(false);
      this.sync.clearStandby();
      setTimeout(() => this.attachHandles(), 0);
    });
  }

  ngOnDestroy(): void {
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

  slotSrc(clipId: number): string {
    return resolveVideoSrc(clipId, this.activeTier() === 'proxy');
  }

  gridClass(): string {
    return COLLAGE_GRID_CLASSES[this.layout()];
  }

  cellClass(index: number, _ch: CameraChannel): string {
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

  promoteChannel(ch: CameraChannel): void {
    this.mainOverride.set(ch);
  }

  toggleLoupe(): void {
    this.loupeOn.update((v) => !v);
    if (this.loupeOn()) this.useProxy.set(false);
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
    const next = Math.max(0, this.currentTime() + dir * (1 / 30));
    this.currentTime.set(next);
    this.sync.seekAll(next);
  }

  seekToRelative(target: number): void {
    this.currentTime.set(target);
    this.sync.seekAll(target);
  }

  seekToAbsoluteTs(ts: number): void {
    const cap = this.capture();
    if (!cap) return;
    const target = Math.max(0, Math.min(this.duration(), ts - cap.key_ts));
    this.currentTime.set(target);
    this.sync.seekAll(target);
  }

  onMasterTime(ev: Event): void {
    const v = ev.target as HTMLVideoElement;
    this.currentTime.set(v.currentTime);
    const abs = this.absoluteTs();
    if (abs !== null) this.timeChanged.emit(abs);
    const next = this.nextCapture();
    if (next) {
      const urls = Object.values(next.slots)
        .filter((s): s is NonNullable<typeof s> => Boolean(s))
        .map((s) => resolveVideoSrc(s.id, s.has_proxy));
      this.sync.maybePreloadNext(next.key_ts, urls, Math.max(0, this.duration() - v.currentTime));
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
      await firstValueFrom(this.http.post(`/api/archive/clip/${clipId}/proxy`, {}));
      this.useProxy.set(true);
    } finally {
      this.buildingProxy.set(false);
    }
  }
}
