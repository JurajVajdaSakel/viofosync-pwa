import { ChangeDetectionStrategy, Component, OnDestroy, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { VsButtonComponent, VsToggleComponent, VsTooltipDirective } from '../../shared/ui';

type ViewfinderMode = 'copy' | 'transcode' | 'stills';

const MODE_OPTIONS: Array<{ label: string; value: ViewfinderMode }> = [
  { label: 'Live Stream (fMP4)', value: 'copy' },
  { label: 'Compat H.264', value: 'transcode' },
  { label: '1 fps Aiming Stills', value: 'stills' },
];

@Component({
  selector: 'vs-camera-viewfinder',
  imports: [FormsModule, VsButtonComponent, VsToggleComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-4 flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold">Live RTSP Viewfinder</h2>
          <p class="text-[11px] text-[var(--vs-muted)]">Aim newly mounted lenses live over the local Wi-Fi link</p>
        </div>
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <input
            type="text"
            [ngModel]="rtspPath()"
            (ngModelChange)="onPathChange($event)"
            placeholder="xxxx.mov"
            vsTooltip="Camera RTSP stream path (default: xxxx.mov)"
            class="vs-input w-28"
          />
          <select
            [ngModel]="mode()"
            (ngModelChange)="onModeChange($event)"
            class="vs-select w-44"
            vsTooltip="Choose fMP4 copy, compatible H.264 transcode, or 1 fps aiming stills"
            aria-label="Viewfinder mode"
          >
            @for (opt of modeOptions; track opt.value) {
              <option [value]="opt.value">{{ opt.label }}</option>
            }
          </select>
          <label class="flex items-center gap-1.5">
            <vs-toggle [checked]="crosshair()" (checkedChange)="crosshair.set($event)" tooltip="Overlay horizon/center aiming crosshair" ariaLabel="Toggle aiming grid" />
            <span>Grid</span>
          </label>
          <vs-button
            [label]="active() ? 'Stop' : 'Start'"
            [icon]="active() ? 'stop' : 'video'"
            size="sm"
            [severity]="active() ? 'danger' : 'primary'"
            [tooltip]="active() ? 'Stop live RTSP viewfinder stream' : 'Start live RTSP viewfinder stream'"
            (clicked)="toggle()"
          />
        </div>
      </div>

      @if (active()) {
        <div class="relative rounded-lg overflow-hidden bg-black aspect-video max-h-96 flex items-center justify-center">
          @if (mode() === 'stills') {
            <img [src]="frameSrc()" alt="Live viewfinder frame" class="w-full h-full object-contain" />
          } @else {
            <video [src]="streamSrc()" autoplay muted playsinline class="w-full h-full object-contain"></video>
          }
          @if (crosshair()) {
            <div class="pointer-events-none absolute inset-0 border border-sky-400/40">
              <div class="absolute left-1/2 top-0 bottom-0 w-px bg-sky-400/60"></div>
              <div class="absolute top-1/2 left-0 right-0 h-px bg-sky-400/60"></div>
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class CameraViewfinderComponent implements OnDestroy {
  readonly modeOptions = MODE_OPTIONS;
  readonly active = signal(false);
  readonly tick = signal(0);
  readonly rtspPath = signal('xxxx.mov');
  readonly mode = signal<ViewfinderMode>('copy');
  readonly crosshair = signal(true);
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  readonly streamSrc = computed(() => {
    const p = encodeURIComponent(this.rtspPath().trim() || 'xxxx.mov');
    const tc = this.mode() === 'transcode' ? '1' : '0';
    return `/api/camera/viewfinder/stream.mp4?path=${p}&transcode=${tc}&t=${this.tick()}`;
  });

  readonly frameSrc = computed(() => {
    const p = encodeURIComponent(this.rtspPath().trim() || 'xxxx.mov');
    return `/api/camera/viewfinder/frame.jpg?path=${p}&t=${this.tick()}`;
  });

  private clearTimer(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private restartLiveFeed(): void {
    if (!this.active()) return;
    this.clearTimer();
    this.tick.set(Date.now());
    if (this.mode() === 'stills') {
      this.pollTimer = setInterval(() => this.tick.set(Date.now()), 1000);
    }
  }

  onPathChange(next: string): void {
    this.rtspPath.set(next);
    this.restartLiveFeed();
  }

  onModeChange(next: ViewfinderMode): void {
    this.mode.set(next);
    this.restartLiveFeed();
  }

  toggle(): void {
    if (this.active()) {
      this.stop();
      return;
    }
    this.active.set(true);
    this.restartLiveFeed();
  }

  stop(): void {
    this.active.set(false);
    this.clearTimer();
  }

  ngOnDestroy(): void {
    this.stop();
  }
}
