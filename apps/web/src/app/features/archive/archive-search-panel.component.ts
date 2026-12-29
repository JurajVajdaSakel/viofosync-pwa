import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import type { GlobalSearchResultDto } from '@viofosync/shared';
import { VsButtonComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-archive-search-panel',
  imports: [FormsModule, VsButtonComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col gap-3">
      <div class="vs-card p-3 flex flex-wrap items-center gap-2">
        <input
          type="text"
          [(ngModel)]="searchQuery"
          placeholder="Search place, street, filename..."
          class="vs-input flex-1 min-w-[200px]"
          vsTooltip="Search across all archived days by street, location, or filename"
          (keyup.enter)="runSearch()"
        />
        <select
          [(ngModel)]="searchAnomaly"
          class="vs-select w-36 shrink-0"
          vsTooltip="Filter results by detected GPS/G-sensor event type"
          aria-label="Event filter"
        >
          <option value="">Any event</option>
          <option value="hard_brake">Hard Brake</option>
          <option value="hard_accel">Hard Accel</option>
        </select>
        <input
          type="number"
          [(ngModel)]="minSpeedKmh"
          min="0"
          max="300"
          placeholder="Min km/h"
          aria-label="Minimum speed km/h"
          vsTooltip="Filter to journeys reaching at least this speed (km/h)"
          class="vs-input w-28 shrink-0"
          (keyup.enter)="runSearch()"
        />
        <div class="flex items-center gap-1.5 shrink-0">
          <vs-button
            label="Search"
            icon="search"
            size="sm"
            tooltip="Run global search across archived captures and journeys"
            (clicked)="runSearch()"
          />
          @if (searchResults()) {
            <vs-button
              label="Clear"
              size="sm"
              severity="secondary"
              tooltip="Clear search results and filters"
              (clicked)="clearSearch()"
            />
          }
          <vs-button
            label="Rescan"
            icon="refresh"
            size="sm"
            severity="secondary"
            [loading]="scanning()"
            tooltip="Scan /recordings for newly added or removed MP4 files"
            (clicked)="rescanRequested.emit()"
          />
        </div>
      </div>

      @if (searchResults(); as sr) {
        <div class="vs-card p-4 flex flex-col gap-3">
          <div class="text-sm font-semibold">
            Search Results: {{ sr.total_captures }} capture(s), {{ sr.total_journeys }} journey(s)
          </div>
          <div class="grid md:grid-cols-2 lg:grid-cols-3 gap-2">
            @for (hit of sr.captures; track hit.day + ':' + hit.key_ts) {
              <button
                type="button"
                (click)="hitSelected.emit({ day: hit.day, keyTs: hit.key_ts })"
                vsTooltip="Jump to this capture in the archive player"
                class="text-left vs-surface-alt rounded-lg p-3 hover:border-[var(--vs-accent)] border border-transparent cursor-pointer"
              >
                <div class="flex items-center justify-between text-xs">
                  <span class="font-medium">{{ hit.day }}</span>
                  <div class="flex gap-1">
                    @for (ch of hit.channels; track ch) {
                      <vs-tag severity="secondary" [value]="ch.toUpperCase()" />
                    }
                  </div>
                </div>
                <div class="text-[11px] text-[var(--vs-muted)] mt-1">
                  {{ hit.place_label || 'Archived capture' }} · {{ hit.anomalies.length }} anomalies
                </div>
              </button>
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class ArchiveSearchPanelComponent {
  private readonly http = inject(HttpClient);

  readonly scanning = input(false);
  readonly searchResults = signal<GlobalSearchResultDto | null>(null);
  readonly hitSelected = output<{ day: string; keyTs: number }>();
  readonly rescanRequested = output<void>();

  searchQuery = '';
  searchAnomaly = '';
  minSpeedKmh: number | null = null;

  async runSearch(): Promise<void> {
    const params: Record<string, string> = {};
    if (this.searchQuery.trim()) params['q'] = this.searchQuery.trim();
    if (this.searchAnomaly) params['anomaly'] = this.searchAnomaly;
    if (this.minSpeedKmh && this.minSpeedKmh > 0) params['min_speed_kmh'] = String(this.minSpeedKmh);
    const res = await firstValueFrom(this.http.get<GlobalSearchResultDto>('/api/archive/search', { params }));
    this.searchResults.set(res);
  }

  clearSearch(): void {
    this.searchResults.set(null);
    this.searchQuery = '';
    this.searchAnomaly = '';
    this.minSpeedKmh = null;
  }
}
