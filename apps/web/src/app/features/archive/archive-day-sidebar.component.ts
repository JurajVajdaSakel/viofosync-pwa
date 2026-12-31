import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ArchiveDayCardDto, CameraVehicleDto } from '@viofosync/shared';
import { formatBytes } from '../../core/format';
import { VsButtonComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-archive-day-sidebar',
  imports: [FormsModule, VsButtonComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-2 flex flex-col gap-2 max-h-[820px] overflow-y-auto h-full">
      @if (vehicles().length > 1) {
        <select
          [ngModel]="selectedVehicleId()"
          (ngModelChange)="onVehicleChange($event)"
          class="vs-select w-full"
          vsTooltip="Filter archived days by vehicle profile"
          aria-label="Vehicle filter"
        >
          <option [ngValue]="null">All vehicles</option>
          @for (v of vehicles(); track v.id) {
            <option [ngValue]="v.id">{{ v.name }}</option>
          }
        </select>
      }
      <div class="flex flex-wrap items-center gap-1 px-0.5">
        <vs-button
          label="Drive"
          size="xs"
          [severity]="showDriving() ? 'primary' : 'secondary'"
          tooltip="Show or hide normal driving recordings"
          (clicked)="toggleDriving.emit()"
        />
        <vs-button
          label="Park"
          size="xs"
          [severity]="showParking() ? 'primary' : 'secondary'"
          tooltip="Show or hide parking mode recordings"
          (clicked)="toggleParking.emit()"
        />
        <vs-button
          label="RO"
          size="xs"
          [severity]="showRo() ? 'primary' : 'secondary'"
          tooltip="Show or hide locked read-only event recordings"
          (clicked)="toggleRo.emit()"
        />
        <vs-button
          label="Incidents"
          size="xs"
          [severity]="onlyIncidents() ? 'danger' : 'secondary'"
          tooltip="Show only days with driving anomalies (hard brake, hard accel, impact) or RO event clips"
          (clicked)="toggleIncidents.emit()"
        />
      </div>

      @for (d of days(); track d.day) {
        <button
          type="button"
          (click)="daySelected.emit(d.day)"
          [vsTooltip]="'Open recordings for ' + d.day + ' (' + d.clip_count + ' clips)'"
          class="text-left rounded-lg p-2.5 flex flex-col gap-1 cursor-pointer border"
          [class]="selectedDay() === d.day ? 'vs-surface-alt border-[var(--vs-accent)]' : 'border-transparent hover:bg-[var(--vs-surface-alt)]'"
        >
          <div class="flex items-center justify-between text-sm font-medium">
            <span>{{ d.day }}</span>
            <span class="text-[11px] text-[var(--vs-muted)]">{{ d.completion_pct }}%</span>
          </div>
          <div class="flex flex-wrap items-center gap-1 text-[11px] text-[var(--vs-muted)]">
            <span>{{ d.clip_count }} clips</span>
            <span>· {{ formatBytes(d.total_bytes) }}</span>
            @if (d.anomaly_count > 0) {
              <vs-tag severity="danger" [value]="d.anomaly_count + ' alerts'" tooltip="Detected driving anomalies (hard brake, hard accel, impact)" />
            }
            @if (d.ro_count > 0) {
              <vs-tag severity="warn" [value]="d.ro_count + ' RO'" tooltip="Locked read-only event clips" />
            }
          </div>
        </button>
      } @empty {
        <div class="p-4 text-xs text-[var(--vs-muted)] text-center">No archived days yet.</div>
      }
    </div>
  `,
})
export class ArchiveDaySidebarComponent {
  readonly days = input<readonly ArchiveDayCardDto[]>([]);
  readonly selectedDay = input<string | null>(null);
  readonly showDriving = input(true);
  readonly showParking = input(true);
  readonly showRo = input(true);
  readonly onlyIncidents = input(false);
  readonly vehicles = input<readonly CameraVehicleDto[]>([]);
  readonly selectedVehicleId = input<number | null>(null);

  readonly daySelected = output<string>();
  readonly vehicleSelected = output<number | null>();
  readonly toggleDriving = output<void>();
  readonly toggleParking = output<void>();
  readonly toggleRo = output<void>();
  readonly toggleIncidents = output<void>();

  readonly formatBytes = formatBytes;

  onVehicleChange(val: number | string | null): void {
    this.vehicleSelected.emit(val === null || val === '' ? null : Number(val));
  }
}
