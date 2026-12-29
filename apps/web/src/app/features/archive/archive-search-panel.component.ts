import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import type { GlobalSearchResultDto } from '@viofosync/shared';

const ANOMALY_OPTIONS = [
  { label: 'Any event', value: null },
  { label: 'Hard Brake', value: 'hard_brake' },
  { label: 'Hard Accel', value: 'hard_accel' },
];

@Component({
  selector: 'vs-archive-search-panel',
  imports: [FormsModule, ButtonModule, InputNumberModule, InputTextModule, SelectModule, TagModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col gap-4">
      <div class="vs-card p-3 flex flex-wrap items-center gap-2">
        <input
          pInputText
          [(ngModel)]="searchQuery"
          placeholder="Search place, street, filename..."
          class="flex-1 min-w-48"
          (keyup.enter)="runSearch()"
        />
        <p-select
          [(ngModel)]="searchAnomaly"
          [options]="anomalyOptions"
          optionLabel="label"
          optionValue="value"
          placeholder="Any event"
          class="w-36"
        />
        <p-inputnumber
          [(ngModel)]="minSpeedKmh"
          [min]="0"
          [max]="300"
          suffix=" km/h"
          placeholder="Min spd"
          class="w-32"
        />
        <p-button label="Search" icon="pi pi-search" size="small" (onClick)="runSearch()" />
        @if (searchResults()) {
          <p-button label="Clear" size="small" severity="secondary" (onClick)="clearSearch()" />
        }
        <p-button
          label="Rescan"
          icon="pi pi-refresh"
          size="small"
          severity="secondary"
          [loading]="scanning()"
          (onClick)="rescanRequested.emit()"
        />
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
                class="text-left vs-surface-alt rounded-lg p-3 hover:border-[var(--vs-accent)] border border-transparent cursor-pointer"
              >
                <div class="flex items-center justify-between text-xs">
                  <span class="font-medium">{{ hit.day }}</span>
                  <div class="flex gap-1">
                    @for (ch of hit.channels; track ch) {
                      <p-tag severity="secondary" [value]="ch.toUpperCase()" />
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
  searchAnomaly: string | null = null;
  minSpeedKmh: number | null = null;
  readonly anomalyOptions = ANOMALY_OPTIONS;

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
    this.searchAnomaly = null;
    this.minSpeedKmh = null;
  }
}
