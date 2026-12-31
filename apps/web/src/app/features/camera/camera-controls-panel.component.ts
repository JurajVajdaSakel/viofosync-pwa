import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  CameraHdrScheduleDto,
  CameraInfoDto,
  CameraPowerOffResultDto,
  CameraWatermarksDto,
  ClockSyncResultDto,
} from '@viofosync/shared';
import { apiErrorMsg } from '../../core/format';
import { VsButtonComponent } from '../../shared/ui';
import { CameraCustomCardComponent } from './camera-custom-card.component';

@Component({
  selector: 'vs-camera-controls-panel',
  imports: [VsButtonComponent, CameraCustomCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (info()) {
      <div class="flex flex-col gap-4">
        <div class="vs-card p-3 flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <vs-button
              [label]="recMeta().label"
              [icon]="recMeta().icon"
              size="sm"
              [severity]="recMeta().severity"
              [loading]="busyRec()"
              [tooltip]="recMeta().tip"
              (clicked)="toggleRecording()"
            />
            <vs-button
              label="Take Snapshot"
              icon="camera"
              size="sm"
              severity="secondary"
              [loading]="busySnap()"
              tooltip="Capture a still photo on the camera SD card (cmd=2017)"
              (clicked)="takeSnapshot()"
            />
            <vs-button
              label="Sync Camera Clock"
              icon="sync"
              size="sm"
              severity="secondary"
              [loading]="busyClock()"
              tooltip="Set camera date and time from the server clock (cmd=3005/3006)"
              (clicked)="syncClock()"
            />
            <vs-button
              label="Turn Off Camera"
              icon="power"
              size="sm"
              severity="danger"
              [loading]="busyPowerOff()"
              tooltip="Arm auto power-off (cmd=3007=1), stop recording (cmd=2001=0), and turn off Wi-Fi (cmd=8201=0) for ~10 min idle shutdown"
              (clicked)="powerOffCamera()"
            />
          </div>
          @if (notice(); as msg) {
            <span class="text-xs text-[var(--vs-muted)]">{{ msg }}</span>
          }
        </div>

        <vs-camera-custom-card
          [hdrSchedule]="hdrSchedule()"
          [watermarks]="watermarks()"
          (notice)="notice.set($event)"
          (changed)="changed.emit()"
        />
      </div>
    }
  `,
})
export class CameraControlsPanelComponent {
  private readonly http = inject(HttpClient);
  readonly info = input<CameraInfoDto | null>(null);
  readonly recording = input<number | null>(null);
  readonly hdrSchedule = input<CameraHdrScheduleDto | null>(null);
  readonly watermarks = input<CameraWatermarksDto | null>(null);
  readonly changed = output<void>();

  readonly busyRec = signal(false);
  readonly busySnap = signal(false);
  readonly busyClock = signal(false);
  readonly busyPowerOff = signal(false);
  readonly notice = signal<string | null>(null);

  readonly recMeta = computed(() =>
    this.recording() === 1
      ? { label: 'Stop Recording', icon: 'stop' as const, severity: 'danger' as const, tip: 'Stop active dashcam recording (cmd=2001&par=0)' }
      : { label: 'Start Recording', icon: 'play' as const, severity: 'primary' as const, tip: 'Start dashcam recording (cmd=2001&par=1)' },
  );

  async toggleRecording(): Promise<void> {
    this.busyRec.set(true);
    this.notice.set(null);
    const nextActive = this.recording() !== 1;
    try {
      await firstValueFrom(this.http.post('/api/camera/recording', { active: nextActive }));
      this.notice.set(nextActive ? 'Recording started.' : 'Recording stopped.');
      this.changed.emit();
    } catch (err: unknown) {
      this.notice.set(apiErrorMsg(err, 'Recording toggle failed'));
    } finally {
      this.busyRec.set(false);
    }
  }

  async takeSnapshot(): Promise<void> {
    this.busySnap.set(true);
    this.notice.set(null);
    try {
      const res = await firstValueFrom(
        this.http.post<{ ok: boolean; raw_status: string | null }>('/api/camera/snapshot', {}),
      );
      this.notice.set(res.ok ? 'Snapshot saved.' : `Snapshot refused (status: ${res.raw_status ?? 'unknown'}).`);
    } catch (err: unknown) {
      this.notice.set(apiErrorMsg(err, 'Snapshot failed'));
    } finally {
      this.busySnap.set(false);
    }
  }

  async syncClock(): Promise<void> {
    this.busyClock.set(true);
    this.notice.set(null);
    try {
      const res = await firstValueFrom(this.http.post<ClockSyncResultDto>('/api/camera/clock/sync', {}));
      this.notice.set(res.ok ? `Clock synced to ${res.date} ${res.time}.` : 'Camera rejected clock sync.');
    } catch (err: unknown) {
      this.notice.set(apiErrorMsg(err, 'Clock sync failed'));
    } finally {
      this.busyClock.set(false);
    }
  }

  async powerOffCamera(): Promise<void> {
    if (!window.confirm('Turn off the dashcam? This will arm auto power-off (~10 min idle), stop recording, and disable Wi-Fi.')) {
      return;
    }
    this.busyPowerOff.set(true);
    this.notice.set(null);
    try {
      const res = await firstValueFrom(this.http.post<CameraPowerOffResultDto>('/api/camera/power-off', {}));
      this.notice.set(res.message);
      if (!res.wifi_disabled) this.changed.emit();
    } catch (err: unknown) {
      this.notice.set(apiErrorMsg(err, 'Camera power-off failed'));
    } finally {
      this.busyPowerOff.set(false);
    }
  }
}
