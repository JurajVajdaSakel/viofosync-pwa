import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  ArchiveCaptureGroupDto,
  ArchiveJourneyDto,
  ClipAnomalyDto,
  TimelineSegment,
  WaveformPeaksDto,
} from '@viofosync/shared';
import { isZoomWheel } from './editor-shortcuts';
import {
  anomalyPinColor,
  buildFilmstripTracks,
  buildSpeedCurvePoints,
  buildWaveformBuckets,
  clientXToTimestamp,
  collectOverlappingWaveTargets,
  flattenWaveformResults,
  pctOf,
} from './editor-timeline-helpers';
import { EditorTimelineToolbarComponent } from './editor-timeline-toolbar.component';

type TimelineDrag =
  | { kind: 'in' }
  | { kind: 'out' }
  | { kind: 'boundary'; index: number };

@Component({
  selector: 'vs-editor-timeline',
  imports: [EditorTimelineToolbarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col h-full gap-2 p-2">
      <vs-editor-timeline-toolbar
        [playing]="playing()"
        [playheadTs]="playheadTs()"
        [inTs]="inTs()"
        [outTs]="outTs()"
        [zoom]="zoom()"
        (togglePlay)="togglePlay.emit()"
        (stepFrame)="stepFrame.emit($event)"
        (splitRequested)="splitRequested.emit()"
        (zoomDelta)="adjustZoom($event)"
        (helpRequested)="helpRequested.emit()"
      />

      <!-- Scrollable Multi-Track Canvas -->
      <div class="flex-1 overflow-x-auto overflow-y-auto rounded-lg border border-[var(--vs-border)] vs-surface-alt" (wheel)="onWheel($event)">
        <div
          #trackArea
          class="vs-gesture-surface relative flex flex-col gap-1.5 p-2 min-h-[190px]"
          [style.width.%]="zoom() * 100"
          (pointermove)="onPointerMove($event)"
          (pointerup)="drag = null"
          (pointercancel)="drag = null"
        >
          <!-- Ruler & Segment Switch Track -->
          <div class="relative h-8 rounded bg-[var(--vs-surface)] border border-[var(--vs-border)] cursor-pointer" (click)="seekByPointer($event)">
            @for (seg of segments(); track seg.id; let i = $index) {
              <button
                type="button"
                class="absolute top-0 bottom-0 px-1.5 text-[10px] font-medium truncate border-r border-black/40 cursor-pointer flex items-center gap-1"
                [class]="selectedSegmentId() === seg.id ? 'bg-[var(--vs-accent)]/35 text-white' : 'bg-[var(--vs-accent)]/15'"
                [style.left.%]="pct(seg.startTs)"
                [style.width.%]="Math.max(1, pct(seg.endTs) - pct(seg.startTs))"
                (click)="$event.stopPropagation(); segmentSelected.emit(seg.id)"
              >
                <span class="uppercase">{{ seg.mainChannel }}</span>
                <span class="opacity-70">{{ seg.layout.replace('_', ' ') }}</span>
                @if (seg.muted) {
                  <i class="pi pi-volume-off text-[9px]"></i>
                }
              </button>
              @if (i < segments().length - 1) {
                <button
                  type="button"
                  aria-label="Move segment boundary"
                  class="absolute top-0 bottom-0 w-2 -ml-1 bg-amber-400/90 hover:bg-amber-300 cursor-ew-resize z-20"
                  [style.left.%]="pct(seg.endTs)"
                  (pointerdown)="$event.stopPropagation(); startDrag($event, { kind: 'boundary', index: i })"
                ></button>
              }
            }
            <!-- Trim In / Out Handles -->
            <button
              type="button"
              aria-label="Trim In handle"
              class="absolute -top-0.5 -bottom-0.5 w-2.5 -ml-1.5 rounded-l bg-emerald-500 cursor-ew-resize z-30"
              [style.left.%]="pct(inTs())"
              (pointerdown)="$event.stopPropagation(); startDrag($event, { kind: 'in' })"
            ></button>
            <button
              type="button"
              aria-label="Trim Out handle"
              class="absolute -top-0.5 -bottom-0.5 w-2.5 -ml-1 rounded-r bg-rose-500 cursor-ew-resize z-30"
              [style.left.%]="pct(outTs())"
              (pointerdown)="$event.stopPropagation(); startDrag($event, { kind: 'out' })"
            ></button>
          </div>

          <!-- Camera Filmstrip Tracks -->
          @for (row of filmstripTracks(); track row.channel) {
            <div class="relative h-9 rounded bg-black/70 overflow-hidden cursor-pointer" (click)="seekByPointer($event)">
              <span class="sticky left-1 z-10 inline-block px-1 py-0.5 rounded bg-black/70 text-[9px] text-white uppercase">
                {{ row.channel }}
              </span>
              @for (tile of row.tiles; track tile.key) {
                <img
                  [src]="tile.src"
                  [alt]="row.channel + ' filmstrip'"
                  loading="lazy"
                  class="absolute top-0 bottom-0 h-full object-cover opacity-85 pointer-events-none"
                  [style.left.%]="tile.leftPct"
                  [style.width.%]="tile.widthPct"
                />
              }
            </div>
          }

          <!-- Audio Waveform Track -->
          <div class="relative h-10 rounded bg-[var(--vs-surface)] flex items-end gap-px px-0.5 overflow-hidden cursor-pointer" (click)="seekByPointer($event)">
            @for (bar of waveformBars(); track $index) {
              <div
                class="flex-1 rounded-t"
                [class]="bar.muted ? 'bg-slate-500/35' : 'bg-sky-400/70'"
                [style.height.%]="Math.max(8, bar.peak * 100)"
              ></div>
            }
          </div>

          <!-- GPS Speed Curve & Anomaly Pins -->
          <div class="relative h-10 rounded bg-[var(--vs-surface)] overflow-hidden cursor-pointer" (click)="seekByPointer($event)">
            @if (speedPointsSvg()) {
              <svg viewBox="0 0 1000 40" preserveAspectRatio="none" class="w-full h-full pointer-events-none">
                <polyline [attr.points]="speedPointsSvg()" fill="none" stroke="#22c55e" stroke-width="2" />
              </svg>
            }
            @for (a of anomalies(); track a.id) {
              <button
                type="button"
                class="absolute top-1 bottom-1 w-1.5 -ml-0.5 rounded-full cursor-pointer"
                [class]="pinColor(a)"
                [style.left.%]="pct(a.ts)"
                [title]="a.kind + ' ' + a.peak_g + 'g'"
                (click)="$event.stopPropagation(); seekRequested.emit(a.ts)"
              ></button>
            }
          </div>

          <!-- Playhead Needle -->
          <div
            class="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white shadow z-40"
            [style.left.%]="pct(playheadTs())"
          ></div>
        </div>
      </div>
    </div>
  `,
})
export class EditorTimelineComponent {
  private readonly http = inject(HttpClient);

  readonly captures = input<readonly ArchiveCaptureGroupDto[]>([]);
  readonly journeys = input<readonly ArchiveJourneyDto[]>([]);
  readonly anomalies = input<readonly ClipAnomalyDto[]>([]);
  readonly segments = input<readonly TimelineSegment[]>([]);
  readonly selectedSegmentId = input<string | null>(null);
  readonly rangeStart = input(0);
  readonly rangeEnd = input(60);
  readonly inTs = input(0);
  readonly outTs = input(60);
  readonly playheadTs = input(0);
  readonly playing = input(false);
  readonly zoom = input(1);

  readonly togglePlay = output<void>();
  readonly stepFrame = output<-1 | 1>();
  readonly splitRequested = output<void>();
  readonly helpRequested = output<void>();
  readonly zoomChange = output<number>();
  readonly seekRequested = output<number>();
  readonly segmentSelected = output<string>();
  readonly trimChanged = output<{ inTs: number; outTs: number }>();
  readonly boundaryMoved = output<{ index: number; ts: number }>();

  private readonly waveSamples = signal<Array<{ ts: number; peak: number }>>([]);
  private lastWaveKey = '';
  readonly Math = Math;
  drag: TimelineDrag | null = null;

  readonly filmstripTracks = computed(() =>
    buildFilmstripTracks(this.captures(), this.rangeStart(), this.rangeEnd()),
  );
  readonly speedPointsSvg = computed(() =>
    buildSpeedCurvePoints(this.journeys(), this.rangeStart(), this.rangeEnd()),
  );
  readonly waveformBars = computed(() =>
    buildWaveformBuckets(this.waveSamples(), this.segments(), this.rangeStart(), this.rangeEnd()),
  );

  constructor() {
    effect(() => {
      const start = this.rangeStart();
      const end = this.rangeEnd();
      const targets = collectOverlappingWaveTargets(this.captures(), start, end);
      const key = `${start}:${end}:${targets.map((t) => t.clipId).join(',')}`;
      if (key === this.lastWaveKey) return;
      this.lastWaveKey = key;
      if (targets.length > 0) void this.loadWaveforms(targets, key);
      else this.waveSamples.set([]);
    });
  }

  pct(ts: number): number {
    return pctOf(ts, this.rangeStart(), this.rangeEnd());
  }

  pinColor(a: ClipAnomalyDto): string {
    return anomalyPinColor(a);
  }

  adjustZoom(delta: number): void {
    this.zoomChange.emit(Math.max(1, Math.min(12, this.zoom() + delta)));
  }

  onWheel(ev: WheelEvent): void {
    if (!isZoomWheel(ev)) return;
    ev.preventDefault();
    this.adjustZoom(ev.deltaY < 0 ? 1 : -1);
  }

  seekByPointer(ev: MouseEvent): void {
    const ts = this.tsFromClientX(ev.clientX, ev.currentTarget as HTMLElement);
    this.seekRequested.emit(ts);
  }

  startDrag(ev: PointerEvent, state: TimelineDrag): void {
    ev.preventDefault();
    (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
    this.drag = state;
  }

  onPointerMove(ev: PointerEvent): void {
    if (!this.drag) return;
    const ts = this.tsFromClientX(ev.clientX, ev.currentTarget as HTMLElement);
    if (this.drag.kind === 'in') this.trimChanged.emit({ inTs: ts, outTs: this.outTs() });
    else if (this.drag.kind === 'out') this.trimChanged.emit({ inTs: this.inTs(), outTs: ts });
    else this.boundaryMoved.emit({ index: this.drag.index, ts });
  }

  private tsFromClientX(clientX: number, container: HTMLElement): number {
    return clientXToTimestamp(clientX, container, this.rangeStart(), this.rangeEnd());
  }

  private async loadWaveforms(targets: ReadonlyArray<{ keyTs: number; clipId: number }>, key: string): Promise<void> {
    const results = await Promise.allSettled(
      targets.map(async (t) => {
        const res = await firstValueFrom(this.http.get<WaveformPeaksDto>(`/api/archive/clip/${t.clipId}/waveform`));
        const bps = Math.max(1, res.buckets_per_sec || 10);
        return res.peaks.map((peak, idx) => ({ ts: t.keyTs + idx / bps, peak }));
      }),
    );
    if (this.lastWaveKey !== key) return;
    this.waveSamples.set(flattenWaveformResults(results));
  }
}
