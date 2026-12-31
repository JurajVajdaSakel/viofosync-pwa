import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import {
  anomalyDisplayMeta,
  formatAnomalyTooltip,
  type ClipAnomalyDto,
  type WaveformPeaksDto,
} from '@viofosync/shared';
import { VsButtonComponent, VsTooltipDirective } from '../../shared/ui';

const RATE_OPTIONS = [
  { label: '0.25x', value: 0.25 },
  { label: '0.5x', value: 0.5 },
  { label: '1x', value: 1 },
  { label: '1.5x', value: 1.5 },
  { label: '2x', value: 2 },
];

@Component({
  selector: 'vs-collage-transport',
  imports: [FormsModule, VsButtonComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col gap-2">
      <div
        class="relative h-10 rounded-lg vs-surface-alt overflow-hidden flex items-end gap-px px-1 cursor-pointer"
        vsTooltip="Click anywhere on the audio waveform to seek"
        (click)="seekByBar($event)"
      >
        @for (pk of waveformBars(); track $index) {
          <div class="flex-1 bg-[var(--vs-accent)]/50 rounded-t" [style.height.%]="Math.max(8, pk * 100)"></div>
        }
        @for (a of anomalies(); track a.id) {
          <div
            class="absolute top-0 bottom-0 w-1"
            [class]="anomalyPinClass(a)"
            [style.left.%]="anomalyPct(a)"
            [vsTooltip]="formatAnomaly(a)"
          ></div>
        }
        <div class="absolute top-0 bottom-0 w-0.5 bg-white shadow" [style.left.%]="progressPct()"></div>
      </div>

      @if (anomalies().length > 0) {
        <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
          @for (a of anomalies(); track a.id) {
            <button
              type="button"
              class="inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium border cursor-pointer"
              [class]="anomalyChipClass(a)"
              [vsTooltip]="'Jump to ' + formatAnomaly(a)"
              (click)="seekToAnomaly(a)"
            >
              <span class="h-1.5 w-1.5 rounded-full" [class]="anomalyPinClass(a)"></span>
              <span>{{ formatAnomaly(a) }}</span>
            </button>
          }
        </div>
      }

      <div class="flex flex-wrap items-center gap-2 text-xs">
        <vs-button
          [icon]="playing() ? 'pause' : 'play'"
          size="xs"
          [tooltip]="playing() ? 'Pause playback (Space)' : 'Play synchronized cameras (Space)'"
          [ariaLabel]="playing() ? 'Pause' : 'Play'"
          (clicked)="togglePlay.emit()"
        />
        <vs-button
          icon="step-back"
          size="xs"
          severity="secondary"
          tooltip="Step backward 1 frame"
          ariaLabel="Step backward"
          (clicked)="stepFrame.emit(-1)"
        />
        <vs-button
          icon="step-forward"
          size="xs"
          severity="secondary"
          tooltip="Step forward 1 frame"
          ariaLabel="Step forward"
          (clicked)="stepFrame.emit(1)"
        />
        <span class="font-mono text-[var(--vs-muted)]">{{ currentTime().toFixed(1) }}s / {{ duration().toFixed(1) }}s</span>

        <select
          [ngModel]="rate()"
          (ngModelChange)="rateChange.emit($event)"
          class="vs-select w-20"
          vsTooltip="Playback speed"
          aria-label="Playback speed"
        >
          @for (opt of rateOptions; track opt.value) {
            <option [ngValue]="opt.value">{{ opt.label }}</option>
          }
        </select>

        <div class="flex flex-wrap items-center gap-3 ml-auto text-[11px] text-[var(--vs-muted)]">
          <label class="flex items-center gap-1.5" vsTooltip="Boost contrast to read license plates in shadows or glare">
            Contrast
            <input type="range" min="1" max="2.4" step="0.1" [(ngModel)]="contrast" class="w-16" />
          </label>
          <label class="flex items-center gap-1.5" vsTooltip="Adjust brightness for night or dark garage clips">
            Bright
            <input type="range" min="0.8" max="2.0" step="0.1" [(ngModel)]="brightness" class="w-16" />
          </label>
        </div>
      </div>
    </div>
  `,
})
export class CollageTransportComponent {
  private readonly http = inject(HttpClient);

  readonly clipId = input<number | null>(null);
  readonly captureKeyTs = input(0);
  readonly anomalies = input<readonly ClipAnomalyDto[]>([]);
  readonly currentTime = input(0);
  readonly duration = input(60);
  readonly playing = input(false);
  readonly rate = input(1);
  readonly contrast = model(1);
  readonly brightness = model(1);

  readonly togglePlay = output<void>();
  readonly stepFrame = output<-1 | 1>();
  readonly seek = output<number>();
  readonly rateChange = output<number>();

  private readonly waveform = signal<WaveformPeaksDto | null>(null);
  readonly rateOptions = RATE_OPTIONS;
  readonly Math = Math;

  readonly progressPct = computed(() => Math.min(100, (this.currentTime() / Math.max(1, this.duration())) * 100));
  readonly waveformBars = computed(() => {
    const peaks = this.waveform()?.peaks ?? [];
    if (peaks.length <= 80) return peaks;
    const step = Math.ceil(peaks.length / 80);
    const out: number[] = [];
    for (let i = 0; i < peaks.length; i += step) out.push(Math.max(...peaks.slice(i, i + step)));
    return out;
  });

  constructor() {
    effect(() => {
      const id = this.clipId();
      if (id) void this.loadWaveform(id);
      else this.waveform.set(null);
    });
  }

  anomalyPct(a: ClipAnomalyDto): number {
    return Math.min(100, Math.max(0, ((a.ts - this.captureKeyTs()) / Math.max(1, this.duration())) * 100));
  }

  anomalyPinClass(a: ClipAnomalyDto): string {
    return anomalyDisplayMeta(a.kind).pinClass;
  }

  anomalyChipClass(a: ClipAnomalyDto): string {
    return anomalyDisplayMeta(a.kind).severity === 'danger'
      ? 'border-[var(--vs-danger)]/50 bg-[var(--vs-danger)]/15 text-[var(--vs-danger)]'
      : 'border-[var(--vs-warn)]/50 bg-[var(--vs-warn)]/15 text-[var(--vs-warn)]';
  }

  formatAnomaly(a: ClipAnomalyDto): string {
    return formatAnomalyTooltip(a);
  }

  seekToAnomaly(a: ClipAnomalyDto): void {
    this.seek.emit(Math.min(this.duration(), Math.max(0, a.ts - this.captureKeyTs())));
  }

  seekByBar(ev: MouseEvent): void {
    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    this.seek.emit(frac * this.duration());
  }

  private async loadWaveform(id: number): Promise<void> {
    try {
      this.waveform.set(await firstValueFrom(this.http.get<WaveformPeaksDto>(`/api/archive/clip/${id}/waveform`)));
    } catch {
      this.waveform.set(null);
    }
  }
}
