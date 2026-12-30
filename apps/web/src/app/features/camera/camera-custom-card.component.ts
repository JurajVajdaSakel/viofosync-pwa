import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import type { CameraHdrScheduleDto, CameraWatermarksDto } from '@viofosync/shared';
import { apiErrorMsg } from '../../core/format';
import { VsButtonComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-camera-custom-card',
  imports: [FormsModule, VsButtonComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible()) {
      <div class="vs-card p-4 grid md:grid-cols-2 gap-4">
        @if (showWatermarks()) {
          <div class="flex flex-col gap-3">
            <h2 class="text-sm font-semibold">Video Watermarks</h2>
            @if (watermarks()?.plate_supported) {
              <label class="flex flex-col gap-1 text-xs">
                <span class="text-[var(--vs-muted)]">License Plate (max 16 ASCII)</span>
                <input type="text" [(ngModel)]="plateDraft" maxlength="16" class="vs-input" vsTooltip="Stamped onto recorded video frames (cmd=8218)" />
              </label>
            }
            @if (watermarks()?.custom_supported) {
              <label class="flex flex-col gap-1 text-xs">
                <span class="text-[var(--vs-muted)]">Custom Stamp (max 20 ASCII)</span>
                <input type="text" [(ngModel)]="customDraft" maxlength="20" class="vs-input" vsTooltip="Custom text watermark stamped onto recordings (cmd=8219)" />
              </label>
            }
            <div class="flex items-center gap-2">
              <vs-button
                label="Save Watermarks"
                icon="save"
                size="sm"
                [loading]="busyWm()"
                tooltip="Write watermark text to the camera and read back to confirm"
                (clicked)="saveWatermarks()"
              />
            </div>
          </div>
        }

        @if (hdrSchedule()?.supported) {
          <div class="flex flex-col gap-3">
            <h2 class="text-sm font-semibold">Auto-HDR Schedule</h2>
            <div class="grid grid-cols-2 gap-3 text-xs">
              <label class="flex flex-col gap-1">
                <span class="text-[var(--vs-muted)]">Start Time</span>
                <input type="time" step="1" [(ngModel)]="hdrStartDraft" class="vs-input" vsTooltip="Time when Auto-HDR switches on (cmd=8251)" />
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-[var(--vs-muted)]">End Time</span>
                <input type="time" step="1" [(ngModel)]="hdrEndDraft" class="vs-input" vsTooltip="Time when Auto-HDR switches off (cmd=8251)" />
              </label>
            </div>
            <div class="flex items-center gap-2">
              <vs-button
                label="Save HDR Schedule"
                icon="save"
                size="sm"
                [loading]="busyHdr()"
                tooltip="Update the camera Auto-HDR schedule and verify via readback"
                (clicked)="saveHdr()"
              />
            </div>
          </div>
        }
      </div>
    }
  `,
})
export class CameraCustomCardComponent {
  private readonly http = inject(HttpClient);
  readonly hdrSchedule = input<CameraHdrScheduleDto | null>(null);
  readonly watermarks = input<CameraWatermarksDto | null>(null);
  readonly notice = output<string>();
  readonly changed = output<void>();

  readonly busyWm = signal(false);
  readonly busyHdr = signal(false);
  plateDraft = '';
  customDraft = '';
  hdrStartDraft = '';
  hdrEndDraft = '';

  readonly showWatermarks = computed(() => {
    const wm = this.watermarks();
    return Boolean(wm?.plate_supported || wm?.custom_supported);
  });
  readonly visible = computed(() => Boolean(this.showWatermarks() || this.hdrSchedule()?.supported));

  constructor() {
    effect(() => this.syncWatermarkDrafts(this.watermarks()));
    effect(() => this.syncHdrDrafts(this.hdrSchedule()));
  }

  private syncWatermarkDrafts(wm: CameraWatermarksDto | null): void {
    if (!wm) return;
    if (wm.plate_supported) this.plateDraft = wm.plate ?? '';
    if (wm.custom_supported) this.customDraft = wm.custom ?? '';
  }

  private syncHdrDrafts(hdr: CameraHdrScheduleDto | null): void {
    if (!hdr?.supported) return;
    this.hdrStartDraft = hdr.start ?? '';
    this.hdrEndDraft = hdr.end ?? '';
  }

  async saveWatermarks(): Promise<void> {
    this.busyWm.set(true);
    const wm = this.watermarks();
    const payload: { plate?: string; custom?: string } = {};
    if (wm?.plate_supported) payload.plate = this.plateDraft;
    if (wm?.custom_supported) payload.custom = this.customDraft;
    try {
      await firstValueFrom(this.http.post('/api/camera/watermarks', payload));
      this.notice.emit('Watermarks saved.');
      this.changed.emit();
    } catch (err: unknown) {
      this.notice.emit(apiErrorMsg(err, 'Failed to save watermarks'));
    } finally {
      this.busyWm.set(false);
    }
  }

  async saveHdr(): Promise<void> {
    this.busyHdr.set(true);
    try {
      await firstValueFrom(
        this.http.post('/api/camera/hdr-schedule', {
          start: this.hdrStartDraft,
          end: this.hdrEndDraft,
        }),
      );
      this.notice.emit('Auto-HDR schedule saved.');
      this.changed.emit();
    } catch (err: unknown) {
      this.notice.emit(apiErrorMsg(err, 'Failed to save Auto-HDR schedule'));
    } finally {
      this.busyHdr.set(false);
    }
  }
}
