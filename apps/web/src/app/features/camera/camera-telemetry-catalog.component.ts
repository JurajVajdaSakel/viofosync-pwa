import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { CameraCatalogDto, CameraGpsDto, CameraInfoDto } from '@viofosync/shared';
import { formatBytes } from '../../core/format';
import { VsProgressComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-camera-info-cards',
  imports: [VsProgressComponent, VsTagComponent, VsTooltipDirective],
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
        <div
          class="vs-card p-3"
          vsTooltip="Free space comes live from cmd=3017; used space sums listed SD recordings from the most recent sync scan. Estimated total = used + free (Novatek has no native total-capacity command)."
        >
          <div class="flex items-center justify-between gap-1">
            <span class="text-xs text-[var(--vs-muted)]">SD Storage</span>
            @if (nominalCardLabel(); as nom) {
              <span class="text-[10px] font-medium text-[var(--vs-muted)]">{{ nom }}</span>
            }
          </div>
          <div class="text-lg font-semibold mt-0.5 tabular-nums">{{ formatBytes(ci.free_space_bytes) }} free</div>
          @if (sdUsedPct(); as pct) {
            <vs-progress [value]="pct" class="mt-1.5" />
            <div class="text-[11px] text-[var(--vs-muted)] mt-1 tabular-nums">
              {{ formatBytes(ci.sd_used_bytes) }} used · ~{{ formatBytes(ci.sd_total_bytes) }} total
            </div>
          } @else {
            <div class="text-[11px] text-[var(--vs-muted)] mt-1">Used / total updates after sync scan</div>
          }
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
        @if (ssdFreeSpace() !== null) {
          <div class="vs-card p-3">
            <div class="text-xs text-[var(--vs-muted)]">SSD Free Space</div>
            <div class="text-lg font-semibold mt-0.5">{{ formatBytes(ssdFreeSpace()) }}</div>
          </div>
        }
        @if (voltageText(); as vt) {
          <div class="vs-card p-3">
            <div class="text-xs text-[var(--vs-muted)]">Vehicle Voltage</div>
            <div class="flex items-center gap-2 mt-0.5">
              <span class="text-lg font-semibold tabular-nums">{{ vt }}</span>
              @if (voltageBadge(); as vb) {
                <vs-tag [severity]="vb.severity" [value]="vb.label" [tooltip]="vb.tip" />
              }
            </div>
          </div>
        }
        @if (powerBadge(); as pb) {
          <div class="vs-card p-3">
            <div class="text-xs text-[var(--vs-muted)]">Power Source</div>
            <vs-tag
              class="mt-1"
              [severity]="pb.severity"
              [value]="pb.label"
              tooltip="Whether a hardwire kit ACC signal is detected"
            />
          </div>
        }
        @if (elapsedText(); as et) {
          <div class="vs-card p-3">
            <div class="text-xs text-[var(--vs-muted)]">Active Clip Timer</div>
            <div class="text-lg font-semibold mt-0.5 tabular-nums">{{ et }}</div>
          </div>
        }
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
  readonly ssdFreeSpace = computed(() => this.info()?.ssd_free_space_bytes ?? null);
  readonly sdUsedPct = computed<number | null>(() => {
    const ci = this.info();
    if (!ci?.sd_total_bytes || ci.sd_total_bytes <= 0 || ci.sd_used_bytes === null || ci.sd_used_bytes === undefined) {
      return null;
    }
    return Math.min(100, Math.max(0, Math.round((ci.sd_used_bytes / ci.sd_total_bytes) * 100)));
  });
  readonly nominalCardLabel = computed<string | null>(() => {
    const bytes = this.info()?.sd_nominal_bytes;
    if (!bytes || bytes <= 0) return null;
    return bytes >= 1_000_000_000_000
      ? `${Math.round(bytes / 1_000_000_000_000)} TB card`
      : `${Math.round(bytes / 1_000_000_000)} GB card`;
  });
  readonly voltageText = computed(() => {
    const v = this.info()?.voltage_v;
    return v !== null && v !== undefined ? `${v.toFixed(2)} V` : null;
  });
  readonly voltageBadge = computed<{ severity: 'danger' | 'warn'; label: string; tip: string } | null>(() => {
    const v = this.info()?.voltage_v;
    if (v === null || v === undefined) return null;
    if (v < 11.8) return { severity: 'danger', label: 'Low', tip: 'Battery voltage is below 11.8 V' };
    if (v < 12.2) return { severity: 'warn', label: 'Caution', tip: 'Battery voltage is below 12.2 V' };
    return null;
  });
  readonly powerBadge = computed<{ severity: 'success' | 'secondary'; label: string } | null>(() => {
    const acc = this.info()?.acc_connected;
    if (acc === null || acc === undefined) return null;
    return acc ? { severity: 'success', label: 'Hardwired (ACC)' } : { severity: 'secondary', label: 'USB Power' };
  });
  readonly elapsedText = computed(() => {
    const sec = this.info()?.recording_elapsed_s;
    if (!sec || sec <= 0) return null;
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  });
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
      } @else if (loading() && !gps()) {
        <div class="flex items-center gap-2 text-xs text-[var(--vs-muted)]">
          <progress class="vs-spinner" aria-label="Loading GPS satellites"></progress>
          <span>Querying live GPS satellites…</span>
        </div>
      } @else {
        <p class="text-xs text-[var(--vs-muted)]">Connect a compatible camera to inspect live satellite telemetry.</p>
      }
    </div>
  `,
})
export class CameraGpsPanelComponent {
  readonly gps = input<CameraGpsDto | null>(null);
  readonly loading = input(false);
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
