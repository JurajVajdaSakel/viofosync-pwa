import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import type { ViewfinderStatusDto } from '@viofosync/shared';
import { apiErrorMsg } from '../../core/format';
import { VsButtonComponent, VsTagComponent, VsToggleComponent, VsTooltipDirective } from '../../shared/ui';

type ViewfinderMode = 'copy' | 'transcode' | 'stills';

const MODE_OPTIONS: Array<{ label: string; value: ViewfinderMode }> = [
  { label: 'Live Stream (fMP4)', value: 'copy' },
  { label: 'Compat H.264', value: 'transcode' },
  { label: '1 fps Aiming Stills', value: 'stills' },
];

@Component({
  selector: 'vs-camera-viewfinder',
  imports: [FormsModule, VsButtonComponent, VsTagComponent, VsToggleComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-4 flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div class="flex items-center gap-2">
            <h2 class="text-sm font-semibold">Live RTSP Viewfinder</h2>
            @if (discovered()) {
              <vs-tag severity="success" value="Auto" tooltip="RTSP stream path discovered from camera (cmd=2019)" />
            }
          </div>
          <p class="text-[11px] text-[var(--vs-muted)]">Aim newly mounted lenses live over the local Wi-Fi link</p>
        </div>
        <div class="flex flex-wrap items-center gap-2 text-xs">
          @if (hasSourceOptions()) {
            <select
              [ngModel]="selectedSource()"
              (ngModelChange)="onSourceChange(+$event)"
              class="vs-select w-36"
              vsTooltip="Switch active camera preview lens or PiP layout"
              aria-label="Preview lens source"
            >
              @for (opt of sourceOptions(); track opt.index) {
                <option [ngValue]="opt.index">{{ opt.value }}</option>
              }
            </select>
          }
          <input
            type="text"
            [ngModel]="rtspPath()"
            (ngModelChange)="onPathChange($event)"
            placeholder="xxxx.mov"
            vsTooltip="Camera RTSP stream path (auto-discovered when supported)"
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
            label="Snap"
            icon="camera"
            size="sm"
            severity="secondary"
            [loading]="snapping()"
            tooltip="Trigger a still photo capture on the camera (cmd=2017)"
            (clicked)="snapPhoto()"
          />
          <vs-button
            [label]="toggleMeta().label"
            [icon]="toggleMeta().icon"
            size="sm"
            [severity]="toggleMeta().severity"
            [tooltip]="toggleMeta().tip"
            (clicked)="toggle()"
          />
        </div>
      </div>

      @if (notice(); as msg) {
        <div class="text-xs text-[var(--vs-muted)]">{{ msg }}</div>
      }

      @if (active()) {
        <div class="relative rounded-lg overflow-hidden bg-black aspect-video max-h-96 flex items-center justify-center">
          @if (isStillsMode()) {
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
export class CameraViewfinderComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  readonly modeOptions = MODE_OPTIONS;
  readonly active = signal(false);
  readonly tick = signal(0);
  readonly rtspPath = signal('xxxx.mov');
  readonly discovered = signal(false);
  readonly sourceOptions = signal<Array<{ index: number; value: string }>>([]);
  readonly selectedSource = signal<number | null>(null);
  readonly snapping = signal(false);
  readonly notice = signal<string | null>(null);
  readonly mode = signal<ViewfinderMode>('copy');
  readonly crosshair = signal(true);
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pathManuallyEdited = false;

  readonly hasSourceOptions = computed(() => this.sourceOptions().length > 0);
  readonly isStillsMode = computed(() => this.mode() === 'stills');
  readonly toggleMeta = computed(() =>
    this.active()
      ? { label: 'Stop', icon: 'stop' as const, severity: 'danger' as const, tip: 'Stop live RTSP viewfinder stream' }
      : { label: 'Start', icon: 'video' as const, severity: 'primary' as const, tip: 'Start live RTSP viewfinder stream' },
  );

  readonly streamSrc = computed(() => {
    const p = encodeURIComponent(this.rtspPath().trim() || 'xxxx.mov');
    const tc = this.mode() === 'transcode' ? '1' : '0';
    return `/api/camera/viewfinder/stream.mp4?path=${p}&transcode=${tc}&t=${this.tick()}`;
  });

  readonly frameSrc = computed(() => {
    const p = encodeURIComponent(this.rtspPath().trim() || 'xxxx.mov');
    return `/api/camera/viewfinder/frame.jpg?path=${p}&t=${this.tick()}`;
  });

  async ngOnInit(): Promise<void> {
    await this.loadStatus();
  }

  private applyStatus(st: ViewfinderStatusDto): void {
    const autoPath = !this.pathManuallyEdited && st.rtsp_path;
    if (autoPath) {
      this.rtspPath.set(st.rtsp_path);
      this.discovered.set(st.discovered);
    }
    this.sourceOptions.set(st.video_source_options);
    this.selectedSource.set(st.video_source_current);
  }

  async loadStatus(): Promise<void> {
    try {
      const st = await firstValueFrom(this.http.get<ViewfinderStatusDto>('/api/camera/viewfinder/status'));
      this.applyStatus(st);
    } catch {
      // Non-fatal: camera may be offline
    }
  }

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
    this.pathManuallyEdited = true;
    this.discovered.set(false);
    this.rtspPath.set(next);
    this.restartLiveFeed();
  }

  onModeChange(next: ViewfinderMode): void {
    this.mode.set(next);
    this.restartLiveFeed();
  }

  async onSourceChange(index: number): Promise<void> {
    this.notice.set(null);
    try {
      await firstValueFrom(this.http.post('/api/camera/viewfinder/source', { value: index }));
      this.selectedSource.set(index);
      this.notice.set('Camera preview source switched.');
      this.restartLiveFeed();
    } catch (err: unknown) {
      this.notice.set(apiErrorMsg(err, 'Failed to switch preview source'));
    }
  }

  async snapPhoto(): Promise<void> {
    this.snapping.set(true);
    this.notice.set(null);
    try {
      const res = await firstValueFrom(
        this.http.post<{ ok: boolean; raw_status: string | null }>('/api/camera/viewfinder/snapshot', {}),
      );
      this.notice.set(res.ok ? 'Snapshot saved on camera SD card.' : `Camera refused snapshot (status: ${res.raw_status ?? 'unknown'}).`);
    } catch (err: unknown) {
      this.notice.set(apiErrorMsg(err, 'Snapshot failed'));
    } finally {
      this.snapping.set(false);
    }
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
