import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, input, output } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { ArchiveJourneyDto } from '@viofosync/shared';
import { formatClockHm } from '../../core/format';
import { VsButtonComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-archive-journeys-panel',
  imports: [VsButtonComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-3 flex flex-col gap-2 max-h-72 overflow-y-auto h-full">
      <div class="flex items-center justify-between">
        <span class="text-xs font-semibold text-[var(--vs-muted)] uppercase">Journeys</span>
        @if (selectedIndex() !== null) {
          <vs-button
            label="Show All"
            size="xs"
            severity="secondary"
            tooltip="Fit the map back to all journeys for this day"
            (clicked)="journeySelected.emit(null)"
          />
        }
      </div>
      @for (j of journeys(); track j.index) {
        <div
          class="vs-surface-alt rounded-lg p-2.5 flex flex-col gap-1 text-xs border cursor-pointer"
          [class]="selectedIndex() === j.index ? 'border-[var(--vs-accent)]' : 'border-transparent hover:border-[var(--vs-border)]'"
          vsTooltip="Click to fit this entire route on the map"
          (click)="journeySelected.emit(j.index)"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="font-medium truncate">
              {{ j.start_label || 'Start' }} &rarr; {{ j.end_label || 'End' }}
            </span>
            <vs-button
              label="Play"
              icon="play"
              size="xs"
              tooltip="Focus this route on the map and start playback from its first clip"
              (clicked)="$event.stopPropagation(); journeyPlayed.emit(j)"
            />
          </div>
          <div class="text-[11px] text-[var(--vs-muted)] flex flex-wrap gap-2">
            <span>{{ formatClockHm(j.start_ts) }} &ndash; {{ formatClockHm(j.end_ts) }}</span>
            <span>{{ (j.distance_m / 1000).toFixed(1) }} km</span>
            <span>{{ Math.round(j.max_speed_mps * 3.6) }} km/h max</span>
            @if (j.anomaly_count > 0) {
              <span class="text-[var(--vs-danger)]">{{ j.anomaly_count }} hard brake</span>
            }
          </div>
        </div>
      } @empty {
        <div class="text-xs text-[var(--vs-muted)] py-4 text-center">No GPS journeys for this day.</div>
      }
    </div>
  `,
})
export class ArchiveJourneysPanelComponent {
  private readonly http = inject(HttpClient);
  readonly journeys = input<readonly ArchiveJourneyDto[]>([]);
  readonly selectedIndex = input<number | null>(null);
  readonly journeySelected = output<number | null>();
  readonly journeyPlayed = output<ArchiveJourneyDto>();
  readonly labelsUpdated = output<ArchiveJourneyDto[]>();
  readonly Math = Math;
  readonly formatClockHm = formatClockHm;

  constructor() {
    effect(() => {
      const list = this.journeys();
      if (list.length > 0) void this.resolveMissingLabels(list);
    });
  }

  private async geocodeOne(lat: number, lon: number) {
    return firstValueFrom(
      this.http.get<{ label: string | null; kind: ArchiveJourneyDto['start_place_kind'] }>('/api/archive/geocode', {
        params: { lat: String(lat), lon: String(lon) },
      }),
    );
  }

  private async tryGeocodeEndpoint(j: ArchiveJourneyDto, which: 'start' | 'end'): Promise<boolean> {
    const labelKey = which === 'start' ? 'start_label' : 'end_label';
    const kindKey = which === 'start' ? 'start_place_kind' : 'end_place_kind';
    if (j[labelKey] || j[kindKey] !== null) return false;
    const lat = which === 'start' ? j.start_lat : j.end_lat;
    const lon = which === 'start' ? j.start_lon : j.end_lon;
    try {
      const res = await this.geocodeOne(lat, lon);
      if (!res.label) return false;
      j[labelKey] = res.label;
      j[kindKey] = res.kind;
      return true;
    } catch {
      return false;
    }
  }

  private async resolveMissingLabels(list: readonly ArchiveJourneyDto[]): Promise<void> {
    const dayKey = list[0]?.day;
    let changed = false;
    const next = list.map((j) => ({ ...j }));
    for (const j of next.slice(0, 6)) {
      const s = await this.tryGeocodeEndpoint(j, 'start');
      const e = await this.tryGeocodeEndpoint(j, 'end');
      changed = changed || s || e;
    }
    if (changed && this.journeys()[0]?.day === dayKey) this.labelsUpdated.emit(next);
  }
}
