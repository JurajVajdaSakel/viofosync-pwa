import { ScrollingModule } from '@angular/cdk/scrolling';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { TagModule } from 'primeng/tag';
import type {
  ArchiveCaptureGroupDto,
  ArchiveDayCardDto,
  ArchiveDayDetailDto,
  ArchiveJourneyDto,
} from '@viofosync/shared';
import { formatBytes } from '../../core/format';
import { CollagePlayerComponent } from '../player/collage-player.component';
import { ArchiveJourneysPanelComponent } from './archive-journeys-panel.component';
import { ArchiveSearchPanelComponent } from './archive-search-panel.component';
import { JourneyMapComponent } from './journey-map.component';

@Component({
  selector: 'vs-archive',
  imports: [
    ScrollingModule,
    ButtonModule,
    TagModule,
    ArchiveJourneysPanelComponent,
    ArchiveSearchPanelComponent,
    CollagePlayerComponent,
    JourneyMapComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-[1600px] mx-auto flex flex-col gap-4">
      <vs-archive-search-panel
        [scanning]="scanning()"
        (hitSelected)="openSearchHit($event.day, $event.keyTs)"
        (rescanRequested)="rescan()"
      />

      <div class="grid lg:grid-cols-12 gap-4">
        <!-- Day sidebar -->
        <div class="lg:col-span-3 vs-card p-2 flex flex-col gap-2 max-h-[820px] overflow-y-auto">
          <div class="flex items-center gap-1 px-1">
            <p-button label="Drive" size="small" [severity]="showDriving() ? 'primary' : 'secondary'" (onClick)="showDriving.set(!showDriving()); loadDays()" />
            <p-button label="Park" size="small" [severity]="showParking() ? 'primary' : 'secondary'" (onClick)="showParking.set(!showParking()); loadDays()" />
            <p-button label="RO" size="small" [severity]="showRo() ? 'primary' : 'secondary'" (onClick)="showRo.set(!showRo()); loadDays()" />
          </div>

          @for (d of days(); track d.day) {
            <button
              type="button"
              (click)="selectDay(d.day)"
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

        <!-- Main Player + Map + Journeys + Captures -->
        <div class="lg:col-span-9 flex flex-col gap-4">
          <vs-collage-player
            [day]="selectedDay()"
            [capture]="activeCapture()"
            [nextCapture]="nextCapture()"
            [journeys]="dayDetail()?.journeys ?? []"
            [stops]="dayDetail()?.stops ?? []"
            [anomalies]="allDayAnomalies()"
            (timeChanged)="currentTs.set($event)"
            (endedNext)="advanceCapture()"
          />

          <div class="grid md:grid-cols-12 gap-4">
            <div class="md:col-span-7 vs-card p-3 h-72">
              <vs-journey-map
                [journeys]="dayDetail()?.journeys ?? []"
                [stops]="dayDetail()?.stops ?? []"
                [anomalies]="allDayAnomalies()"
                [currentTs]="currentTs()"
                (seekTimestamp)="seekByTimestamp($event)"
              />
            </div>

            <div class="md:col-span-5">
              <vs-archive-journeys-panel
                [journeys]="dayDetail()?.journeys ?? []"
                (journeyPlayed)="playJourney($event)"
                (labelsUpdated)="updateJourneyLabels($event)"
              />
            </div>
          </div>

          <!-- Virtualized Captures List -->
          <div class="vs-card overflow-hidden">
            @if (captures().length === 0) {
              <div class="p-6 text-center text-xs text-[var(--vs-muted)]">No captures for this day.</div>
            } @else {
              <cdk-virtual-scroll-viewport [itemSize]="66" class="h-[340px] w-full">
                <button
                  type="button"
                  *cdkVirtualFor="let cap of captures(); trackBy: trackByCap"
                  (click)="activeKeyTs.set(cap.key_ts)"
                  class="w-full h-[66px] px-3 border-b border-[var(--vs-border)] flex items-center gap-3 text-left text-xs cursor-pointer"
                  [class]="activeKeyTs() === cap.key_ts ? 'bg-[var(--vs-surface-alt)]' : 'hover:bg-[var(--vs-surface-alt)]/60'"
                >
                  <img
                    [src]="capThumb(cap)"
                    alt="Capture thumbnail"
                    loading="lazy"
                    class="w-20 h-11 object-cover rounded bg-black shrink-0"
                  />
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                      <span class="font-mono font-medium">{{ formatClock(cap.key_ts) }}</span>
                      @for (ch of cap.channels; track ch) {
                        <p-tag severity="secondary" [value]="ch.toUpperCase()" />
                      }
                      @if (cap.kind !== 'normal') {
                        <p-tag [severity]="cap.kind === 'ro' ? 'danger' : 'info'" [value]="cap.kind.toUpperCase()" />
                      }
                      @if (cap.anomalies.length > 0) {
                        <p-tag severity="danger" value="Hard Brake" />
                      }
                    </div>
                    <div class="text-[11px] text-[var(--vs-muted)] mt-0.5">{{ Math.round(cap.duration_s) }}s</div>
                  </div>
                </button>
              </cdk-virtual-scroll-viewport>
            }
          </div>
        </div>
      </div>
    </div>
  `,
})
export class ArchiveComponent implements OnInit {
  private readonly http = inject(HttpClient);

  readonly days = signal<ArchiveDayCardDto[]>([]);
  readonly selectedDay = signal<string | null>(null);
  readonly dayDetail = signal<ArchiveDayDetailDto | null>(null);
  readonly activeKeyTs = signal<number | null>(null);
  readonly currentTs = signal<number | null>(null);
  readonly showDriving = signal(true);
  readonly showParking = signal(true);
  readonly showRo = signal(true);
  readonly scanning = signal(false);

  readonly formatBytes = formatBytes;
  readonly Math = Math;

  readonly captures = computed(() => this.dayDetail()?.captures ?? []);
  readonly activeCapture = computed<ArchiveCaptureGroupDto | null>(() => {
    const key = this.activeKeyTs();
    const list = this.captures();
    return list.find((c) => c.key_ts === key) ?? list[0] ?? null;
  });
  readonly nextCapture = computed<ArchiveCaptureGroupDto | null>(() => {
    const cur = this.activeCapture();
    const list = this.captures();
    if (!cur) return null;
    const idx = list.findIndex((c) => c.key_ts === cur.key_ts);
    return idx >= 0 && idx + 1 < list.length ? list[idx + 1] : null;
  });
  readonly allDayAnomalies = computed(() => this.captures().flatMap((c) => c.anomalies));

  async ngOnInit(): Promise<void> {
    await this.loadDays();
  }

  trackByCap = (_i: number, c: ArchiveCaptureGroupDto) => c.key_ts;

  capThumb(cap: ArchiveCaptureGroupDto): string {
    const id = cap.slots.front?.id ?? Object.values(cap.slots)[0]?.id;
    return id ? `/api/archive/clip/${id}/thumb` : '';
  }

  formatClock(ts: number): string {
    return new Date(ts * 1000).toLocaleTimeString();
  }

  async loadDays(): Promise<void> {
    const res = await firstValueFrom(
      this.http.get<{ days: ArchiveDayCardDto[] }>('/api/archive/days', {
        params: {
          driving: String(this.showDriving()),
          parking: String(this.showParking()),
          ro: String(this.showRo()),
        },
      }),
    );
    this.days.set(res.days);
    if (!this.selectedDay() && res.days.length > 0) {
      await this.selectDay(res.days[0].day);
    }
  }

  async selectDay(day: string): Promise<void> {
    this.selectedDay.set(day);
    const detail = await firstValueFrom(
      this.http.get<ArchiveDayDetailDto>(`/api/archive/day/${encodeURIComponent(day)}`, {
        params: {
          driving: String(this.showDriving()),
          parking: String(this.showParking()),
          ro: String(this.showRo()),
        },
      }),
    );
    this.dayDetail.set(detail);
    this.activeKeyTs.set(detail.captures[0]?.key_ts ?? null);
  }

  updateJourneyLabels(journeys: ArchiveJourneyDto[]): void {
    const detail = this.dayDetail();
    if (detail) this.dayDetail.set({ ...detail, journeys });
  }

  playJourney(j: ArchiveJourneyDto): void {
    if (j.capture_keys.length > 0) this.activeKeyTs.set(j.capture_keys[0]);
  }

  seekByTimestamp(ts: number): void {
    const cap = this.captures().find((c) => ts >= c.key_ts && ts <= c.key_ts + c.duration_s);
    if (cap) this.activeKeyTs.set(cap.key_ts);
    this.currentTs.set(ts);
  }

  advanceCapture(): void {
    const next = this.nextCapture();
    if (next) this.activeKeyTs.set(next.key_ts);
  }

  async openSearchHit(day: string, keyTs: number): Promise<void> {
    await this.selectDay(day);
    this.activeKeyTs.set(keyTs);
  }

  async rescan(): Promise<void> {
    this.scanning.set(true);
    try {
      await firstValueFrom(this.http.post('/api/archive/rescan', {}));
      await this.loadDays();
    } finally {
      this.scanning.set(false);
    }
  }
}
