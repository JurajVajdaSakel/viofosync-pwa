import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, input, output } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import type { ArchiveJourneyDto } from '@viofosync/shared';

@Component({
  selector: 'vs-archive-journeys-panel',
  imports: [ButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-3 flex flex-col gap-2 max-h-72 overflow-y-auto h-full">
      <div class="text-xs font-semibold text-[var(--vs-muted)] uppercase">Journeys</div>
      @for (j of journeys(); track j.index) {
        <div class="vs-surface-alt rounded-lg p-2.5 flex flex-col gap-1 text-xs">
          <div class="flex items-center justify-between gap-2">
            <span class="font-medium truncate">
              {{ j.start_label || 'Start' }} &rarr; {{ j.end_label || 'End' }}
            </span>
            <p-button label="Play" size="small" (onClick)="journeyPlayed.emit(j)" />
          </div>
          <div class="text-[11px] text-[var(--vs-muted)] flex flex-wrap gap-2">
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
  readonly journeyPlayed = output<ArchiveJourneyDto>();
  readonly labelsUpdated = output<ArchiveJourneyDto[]>();
  readonly Math = Math;

  constructor() {
    effect(() => {
      const list = this.journeys();
      if (list.length > 0) void this.resolveMissingLabels(list);
    });
  }

  private async resolveMissingLabels(list: readonly ArchiveJourneyDto[]): Promise<void> {
    let changed = false;
    const next = list.map((j) => ({ ...j }));
    for (const j of next.slice(0, 6)) {
      if (j.start_label || j.start_place_kind !== null) continue;
      try {
        const res = await firstValueFrom(
          this.http.get<{ label: string | null; kind: ArchiveJourneyDto['start_place_kind'] }>('/api/archive/geocode', {
            params: { lat: String(j.start_lat), lon: String(j.start_lon) },
          }),
        );
        if (res.label) {
          j.start_label = res.label;
          j.start_place_kind = res.kind;
          changed = true;
        }
      } catch {
        // Offline or rate-limited; keep coordinate fallback.
      }
    }
    if (changed) this.labelsUpdated.emit(next);
  }
}
