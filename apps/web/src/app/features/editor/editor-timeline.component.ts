import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  formatAnomalyTooltip,
  type ArchiveCaptureGroupDto,
  type ArchiveJourneyDto,
  type ClipAnomalyDto,
  type TimelineSegment,
  type WaveformPeaksDto,
} from '@viofosync/shared';
import { VsTooltipDirective } from '../../shared/ui';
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
  imports: [EditorTimelineToolbarComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col h-full gap-2 p-2">
      <vs-editor-timeline-toolbar
        [playing]="playing()"
        [playheadTs]="playheadTs()"
        [inTs]="inTs()"
        [outTs]="outTs()"
        [zoom]="zoom()"
        [rate]="rate()"
        (togglePlay)="togglePlay.emit()"
        (stepFrame)="stepFrame.emit($event)"
        (splitRequested)="splitRequested.emit()"
        (zoomDelta)="adjustZoom($event)"
        (rateChange)="rateChange.emit($event)"
        (helpRequested)="helpRequested.emit()"
      />

      <div class="flex-1 min-h-0 overflow-x-auto overflow-y-auto rounded-lg border border-[var(--vs-border)] vs-surface-alt" (wheel)="onWheel($event)">
        <div
          #trackArea
          class="vs-gesture-surface relative flex flex-col gap-1.5 p-2 min-h-[160px]"
          [style.width.%]="zoom() * 100"
          (pointermove)="onPointerMove($event)"
          (pointerup)="endDrag()"
          (pointercancel)="endDrag()"
        >
          <!-- Ruler & Segment Switch Track -->
          <div class="relative h-8 rounded bg-[var(--vs-surface)] border border-[var(--vs-border)] cursor-pointer" vsTooltip="Click ruler to scrub playhead; drag green/red edges to trim" (click)="seekByPointer($event)">
            @for (seg of segments(); track seg.id; let i = $index) {
              <button
                type="button"
                class="absolute top-0 bottom-0 px-1.5 text-[10px] font-medium truncate border-r border-black/40 cursor-pointer flex items-center gap-1"
                [class]="selectedSegmentId() === seg.id ? 'bg-[var(--vs-accent)]/35 text-white' : 'bg-[var(--vs-accent)]/15'"
                [style.left.%]="pct(seg.startTs)"
                [style.width.%]="Math.max(1, pct(seg.endTs) - pct(seg.startTs))"
                [vsTooltip]="'Select segment: ' + seg.mainChannel.toUpperCase() + ' (' + seg.layout.replace('_', ' ') + ')'"
                (click)="$event.stopPropagation(); segmentSelected.emit(seg.id)"
              >
                <span class="uppercase">{{ seg.mainChannel }}</span>
                <span class="opacity-70">{{ seg.layout.replace('_', ' ') }}</span>
              </button>
              @if (i < segments().length - 1) {
                <button
                  type="button"
                  aria-label="Move segment boundary"
                  vsTooltip="Drag to move cut boundary between segments"
                  class="absolute top-0 bottom-0 w-2 -ml-1 bg-amber-400/90 hover:bg-amber-300 cursor-ew-resize z-20"
                  [style.left.%]="pct(seg.endTs)"
                  (pointerdown)="$event.stopPropagation(); startDrag($event, { kind: 'boundary', index: i })"
                ></button>
              }
            }
            <button
              type="button"
              aria-label="Trim In handle"
              vsTooltip="Drag to adjust Trim In start point (I)"
              class="absolute -top-0.5 -bottom-0.5 w-2.5 -ml-1.5 rounded-l bg-emerald-500 cursor-ew-resize z-30"
              [style.left.%]="pct(inTs())"
              (pointerdown)="$event.stopPropagation(); startDrag($event, { kind: 'in' })"
            ></button>
            <button
              type="button"
              aria-label="Trim Out handle"
              vsTooltip="Drag to adjust Trim Out end point (O)"
              class="absolute -top-0.5 -bottom-0.5 w-2.5 -ml-1 rounded-r bg-rose-500 cursor-ew-resize z-30"
              [style.left.%]="pct(outTs())"
              (pointerdown)="$event.stopPropagation(); startDrag($event, { kind: 'out' })"
            ></button>
          </div>

          <!-- Camera Filmstrip Tracks -->
          @for (row of filmstripTracks(); track row.channel) {
            <div class="relative h-9 rounded bg-black/70 overflow-hidden cursor-pointer" (click)="seekByPointer($event)">
              <span class="sticky left-1 z-10 inline-block px-1 py-0.5 rounded bg-black/75 text-[9px] text-white uppercase font-semibold">
                {{ row.channel }}
              </span>
              @for (tile of row.tiles; track tile.key) {
                @if (!failedTiles().has(tile.key)) {
                  <img
                    [src]="tile.src"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    class="absolute top-0 bottom-0 h-full object-cover opacity-85 pointer-events-none"
                    [style.left.%]="tile.leftPct"
                    [style.width.%]="tile.widthPct"
                    (error)="markTileFailed(tile.key)"
                  />
                } @else {
                  <div
                    class="absolute top-0.5 bottom-0.5 rounded bg-slate-700/70 border border-slate-500/40 pointer-events-none"
                    [style.left.%]="tile.leftPct"
                    [style.width.%]="tile.widthPct"
                  ></div>
                }
              }
            </div>
          }

          <!-- Audio Waveform Track -->
          <div class="relative h-9 rounded bg-[var(--vs-surface)] flex items-end gap-px px-0.5 overflow-hidden cursor-pointer" vsTooltip="Audio waveform track (grayed sections are muted)" (click)="seekByPointer($event)">
            @for (bar of waveformBars(); track $index) {
              <div
                class="flex-1 rounded-t"
                [class]="bar.muted ? 'bg-slate-500/35' : 'bg-sky-400/70'"
                [style.height.%]="Math.max(8, bar.peak * 100)"
              ></div>
            }
          </div>

          <!-- GPS Speed Curve & Anomaly Pins -->
          <div class="relative h-9 rounded bg-[var(--vs-surface)] overflow-hidden cursor-pointer" vsTooltip="GPS speed curve & driving anomaly pins (red: brake/impact, amber: accel/turn)" (click)="seekByPointer($event)">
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
                [vsTooltip]="formatAnomaly(a)"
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
export class EditorTimelineComponent implements OnDestroy {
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
  readonly rate = input(1);

  readonly togglePlay = output<void>();
  readonly stepFrame = output<-1 | 1>();
  readonly splitRequested = output<void>();
  readonly helpRequested = output<void>();
  readonly zoomChange = output<number>();
  readonly rateChange = output<number>();
  readonly seekRequested = output<number>();
  readonly segmentSelected = output<string>();
  readonly trimChanged = output<{ inTs: number; outTs: number }>();
  readonly boundaryMoved = output<{ index: number; ts: number }>();

  private readonly waveSamples = signal<Array<{ ts: number; peak: number }>>([]);
  readonly failedTiles = signal<ReadonlySet<string>>(new Set());
  private lastWaveKey = '';
  private waveRunId = 0;
  private destroyed = false;
  private dragRafId: number | null = null;
  private pendingDrag: { clientX: number; container: HTMLElement } | null = null;
  private lastDragTs: number | null = null;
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
      this.failedTiles.set(new Set());
      if (targets.length > 0) void this.loadWaveforms(targets, key);
      else this.waveSamples.set([]);
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.waveRunId += 1;
    this.cancelPendingDragRaf();
  }

  private cancelPendingDragRaf(): void {
    if (this.dragRafId !== null) {
      cancelAnimationFrame(this.dragRafId);
      this.dragRafId = null;
    }
    this.pendingDrag = null;
  }

  markTileFailed(key: string): void {
    this.failedTiles.update((prev) => new Set([...prev, key]));
  }

  pct(ts: number): number {
    return pctOf(ts, this.rangeStart(), this.rangeEnd());
  }

  pinColor(a: ClipAnomalyDto): string {
    return anomalyPinColor(a);
  }

  formatAnomaly(a: ClipAnomalyDto): string {
    return formatAnomalyTooltip(a);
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
    this.lastDragTs = null;
  }

  endDrag(): void {
    this.drag = null;
    this.lastDragTs = null;
    this.cancelPendingDragRaf();
  }

  onPointerMove(ev: PointerEvent): void {
    if (!this.drag) return;
    this.pendingDrag = { clientX: ev.clientX, container: ev.currentTarget as HTMLElement };
    if (this.dragRafId !== null) return;
    this.dragRafId = requestAnimationFrame(() => {
      this.dragRafId = null;
      const pending = this.pendingDrag;
      const state = this.drag;
      this.pendingDrag = null;
      if (!pending || !state) return;
      const ts = this.tsFromClientX(pending.clientX, pending.container);
      if (ts === this.lastDragTs) return;
      this.lastDragTs = ts;
      if (state.kind === 'in') this.trimChanged.emit({ inTs: ts, outTs: this.outTs() });
      else if (state.kind === 'out') this.trimChanged.emit({ inTs: this.inTs(), outTs: ts });
      else this.boundaryMoved.emit({ index: state.index, ts });
    });
  }

  private tsFromClientX(clientX: number, container: HTMLElement): number {
    return clientXToTimestamp(clientX, container, this.rangeStart(), this.rangeEnd());
  }

  private async fetchSingleWaveform(target: { keyTs: number; clipId: number }): Promise<Array<{ ts: number; peak: number }>> {
    const res = await firstValueFrom(
      this.http.get<WaveformPeaksDto>(`/api/archive/clip/${target.clipId}/waveform`, {
        params: { non_blocking: '1' },
      }),
    );
    const bps = Math.max(1, res.buckets_per_sec || 10);
    return res.peaks.map((peak, idx) => ({ ts: target.keyTs + idx / bps, peak }));
  }

  private async loadWaveforms(targets: ReadonlyArray<{ keyTs: number; clipId: number }>, key: string): Promise<void> {
    const runId = ++this.waveRunId;
    const results: Array<PromiseSettledResult<Array<{ ts: number; peak: number }>>> = [];
    let nextIdx = 0;

    const worker = async () => {
      while (nextIdx < targets.length) {
        if (this.destroyed || this.lastWaveKey !== key || this.waveRunId !== runId) return;
        const idx = nextIdx++;
        try {
          const val = await this.fetchSingleWaveform(targets[idx]);
          results[idx] = { status: 'fulfilled', value: val };
        } catch (reason) {
          results[idx] = { status: 'rejected', reason };
        }
      }
    };

    await Promise.all([worker(), worker()]);
    if (this.destroyed || this.lastWaveKey !== key || this.waveRunId !== runId) return;
    this.waveSamples.set(flattenWaveformResults(results));
  }
}
