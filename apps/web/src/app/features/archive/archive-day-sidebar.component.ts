import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import type { ArchiveDayCardDto, CameraVehicleDto } from '@viofosync/shared';
import { formatBytes } from '../../core/format';

@Component({
  selector: 'vs-archive-day-sidebar',
  imports: [FormsModule, ButtonModule, SelectModule, TagModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-2 flex flex-col gap-2 max-h-[820px] overflow-y-auto h-full">
      @if (vehicles().length > 1) {
        <p-select
          [ngModel]="selectedVehicleId()"
          (ngModelChange)="vehicleSelected.emit($event)"
          [options]="vehicleOptions()"
          optionLabel="label"
          optionValue="value"
          placeholder="All vehicles"
        />
      }
      <div class="flex items-center gap-1 px-1">
        <p-button
          label="Drive"
          size="small"
          [severity]="showDriving() ? 'primary' : 'secondary'"
          (onClick)="toggleDriving.emit()"
        />
        <p-button
          label="Park"
          size="small"
          [severity]="showParking() ? 'primary' : 'secondary'"
          (onClick)="toggleParking.emit()"
        />
        <p-button
          label="RO"
          size="small"
          [severity]="showRo() ? 'primary' : 'secondary'"
          (onClick)="toggleRo.emit()"
        />
      </div>

      @for (d of days(); track d.day) {
        <button
          type="button"
          (click)="daySelected.emit(d.day)"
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
              <p-tag severity="danger" [value]="d.anomaly_count + ' alerts'" />
            }
            @if (d.ro_count > 0) {
              <p-tag severity="warn" [value]="d.ro_count + ' RO'" />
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
  readonly vehicles = input<readonly CameraVehicleDto[]>([]);
  readonly selectedVehicleId = input<number | null>(null);

  readonly daySelected = output<string>();
  readonly vehicleSelected = output<number | null>();
  readonly toggleDriving = output<void>();
  readonly toggleParking = output<void>();
  readonly toggleRo = output<void>();

  readonly vehicleOptions = computed(() => [
    { label: 'All vehicles', value: null },
    ...this.vehicles().map((v) => ({ label: v.name, value: v.id })),
  ]);
  readonly formatBytes = formatBytes;
}
