import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { CameraCatalogDto, CameraGpsDto, CameraInfoDto } from '@viofosync/shared';
import { formatBytes } from '../../core/format';
import { VsTagComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-camera-info-cards',
  imports: [VsTagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (info(); as ci) {
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="vs-card p-3">
          <div class="text-xs text-[var(--vs-muted)]">Model</div>
          <div class="text-lg font-semibold mt-0.5">{{ ci.model }}</div>
          <div class="text-xs text-[var(--vs-muted)]">{{ firmwareLabel() }}</div>
        </div>
        <div class="vs-card p-3">
          <div class="text-xs text-[var(--vs-muted)]">Detected Lenses</div>
          <div class="text-lg font-semibold mt-0.5">{{ ci.camera_tag ?? '—' }}</div>
        </div>
        <div class="vs-card p-3">
          <div class="text-xs text-[var(--vs-muted)]">SD Free Space</div>
          <div class="text-lg font-semibold mt-0.5">{{ formatBytes(ci.free_space_bytes) }}</div>
        </div>
        <div class="vs-card p-3">
          <div class="text-xs text-[var(--vs-muted)]">SD Card Status</div>
          <vs-tag
            class="mt-1"
            [severity]="cardTagSeverity()"
            [value]="ci.card_status_label ?? 'unknown'"
            tooltip="Current status of the dashcam SD card"
          />
        </div>
      </div>
    }
  `,
})
export class CameraInfoCardsComponent {
  readonly info = input<CameraInfoDto | null>(null);
  readonly formatBytes = formatBytes;
  readonly firmwareLabel = computed(() => {
    const ci = this.info();
    return ci?.firmware_parts?.version ?? ci?.firmware ?? '—';
  });
  readonly cardTagSeverity = computed<'success' | 'danger'>(() =>
    this.info()?.card_status === 1 ? 'success' : 'danger',
  );
}

@Component({
  selector: 'vs-camera-gps-panel',
  imports: [VsTagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-4 flex flex-col gap-3 h-full">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-semibold">Live GPS Fix &amp; Satellites</h2>
        @if (gps()?.supported) {
          <vs-tag [severity]="gpsTagSeverity()" [value]="gpsTagLabel()" tooltip="Tracked vs in-view GPS satellites" />
        }
      </div>
      @if (gps()?.supported) {
        @if (gps()?.fix) {
          <div class="text-xs text-[var(--vs-muted)] font-mono">
            {{ gps()?.lat?.toFixed(5) }}, {{ gps()?.lon?.toFixed(5) }}
          </div>
        }
        <div class="flex items-end gap-1.5 h-24 pt-2 border-t border-[var(--vs-border)]">
          @for (sat of gps()?.satellites ?? []; track sat.num) {
            <div class="flex-1 flex flex-col items-center gap-1 min-w-[14px]">
              <div class="w-full bg-[var(--vs-surface-alt)] rounded-t h-16 flex items-end overflow-hidden">
                <div
                  class="w-full transition-all"
                  [class]="sat.snr > 0 ? 'bg-[var(--vs-ok)]' : 'bg-[var(--vs-border)]'"
                  [style.height.%]="Math.min(100, Math.max(4, sat.snr * 2))"
                ></div>
              </div>
              <span class="text-[10px] text-[var(--vs-muted)]">{{ sat.num }}</span>
            </div>
          }
        </div>
      } @else {
        <p class="text-xs text-[var(--vs-muted)]">Connect a compatible camera to inspect live satellite telemetry.</p>
      }
    </div>
  `,
})
export class CameraGpsPanelComponent {
  readonly gps = input<CameraGpsDto | null>(null);
  readonly Math = Math;
  readonly gpsTagSeverity = computed<'success' | 'warn'>(() => (this.gps()?.fix ? 'success' : 'warn'));
  readonly gpsTagLabel = computed(() => {
    const g = this.gps();
    return g?.fix ? `${g.tracked}/${g.in_view} sats` : 'No fix';
  });
}

@Component({
  selector: 'vs-camera-settings-catalog',
  imports: [FormsModule, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (catalog(); as cat) {
      <div class="vs-card p-4 flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold">Writable Settings Catalog ({{ cat.model }})</h2>
          @if (cat.recording === 1) {
            <vs-tag severity="danger" value="Recording Active" tooltip="Some settings pause recording briefly while applying" />
          }
        </div>
        <div class="grid md:grid-cols-2 lg:grid-cols-3 gap-3">
          @for (s of cat.settings; track s.cmd) {
            <div class="vs-surface-alt rounded-lg p-3 flex flex-col gap-1.5">
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-medium truncate" [vsTooltip]="s.description || s.key">{{ s.key }}</span>
                <span class="text-[10px] font-mono text-[var(--vs-muted)]">#{{ s.cmd }}</span>
              </div>
              <select
                [ngModel]="s.current"
                (ngModelChange)="settingChanged.emit({ key: s.key, value: +$event })"
                [disabled]="!s.supported"
                class="vs-select w-full"
                [vsTooltip]="s.supported ? 'Change camera setting (verified by readback)' : (s.unsupported_reason || 'Read-only setting')"
                [attr.aria-label]="s.key"
              >
                @for (opt of s.options; track opt.index) {
                  <option [ngValue]="opt.index">{{ opt.value }}</option>
                }
              </select>
              @if (!s.supported && s.unsupported_reason) {
                <span class="text-[11px] text-[var(--vs-warn)]">{{ s.unsupported_reason }}</span>
              }
            </div>
          }
        </div>
      </div>
    }
  `,
})
export class CameraSettingsCatalogComponent {
  readonly catalog = input<CameraCatalogDto | null>(null);
  readonly settingChanged = output<{ key: string; value: number }>();
}
