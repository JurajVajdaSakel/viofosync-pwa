import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, ViewChild, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import {
  journeyAnomalyBadges,
  type ArchiveCaptureGroupDto,
  type ArchiveDayDetailDto,
  type JourneyListItemDto,
} from '@viofosync/shared';
import { formatClockHm } from '../../core/format';
import { VehiclesStore } from '../../core/vehicles.store';
import { VsTagComponent, VsTooltipDirective } from '../../shared/ui';
import { ArchiveCaptureListComponent } from '../archive/archive-capture-list.component';
import { resolveMissingJourneyLabels } from '../archive/journey-labels';
import { JourneyMapComponent } from '../archive/journey-map.component';
import {
  applySeekTimestamp,
  filterCapturesForJourney,
  findActiveAndNextCapture,
  resolveJourneyStartCaptureKey,
} from '../archive/map-types';
import { CollagePlayerComponent } from '../player/collage-player.component';

@Component({
  selector: 'vs-journeys',
  imports: [
    FormsModule,
    RouterLink,
    CollagePlayerComponent,
    JourneyMapComponent,
    ArchiveCaptureListComponent,
    VsTagComponent,
    VsTooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-[1600px] mx-auto grid lg:grid-cols-12 gap-4">
      <!-- Left: All GPS Journeys List -->
      <aside class="lg:col-span-4 vs-card p-3 flex flex-col gap-3 lg:max-h-[calc(100dvh-96px)]">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <h1 class="text-sm font-semibold">Journeys</h1>
            <vs-tag severity="secondary" [value]="String(filteredJourneys().length)" tooltip="Matching GPS driving journeys" />
          </div>
          @if (vehiclesStore.vehicles().length > 1) {
            <select
              [ngModel]="selectedVehicleId()"
              (ngModelChange)="selectVehicle($event)"
              class="vs-select max-w-[140px]"
              vsTooltip="Filter journeys by vehicle"
              aria-label="Filter by vehicle"
            >
              <option [ngValue]="null">All vehicles</option>
              @for (v of vehiclesStore.vehicles(); track v.id) {
                <option [ngValue]="v.id">{{ v.name }}</option>
              }
            </select>
          }
        </div>

        <div class="flex items-center gap-2">
          <input
            type="text"
            [ngModel]="searchQuery()"
            (ngModelChange)="searchQuery.set($event)"
            placeholder="Filter by place or date..."
            class="vs-input flex-1 min-w-0"
            vsTooltip="Filter journeys by start/end location or YYYY-MM-DD date"
            aria-label="Filter journeys"
          />
          <button
            type="button"
            (click)="onlyIncidents.update((v) => !v)"
            vsTooltip="Show only journeys containing driving anomalies (hard brake, hard accel, impact)"
            class="shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-medium border cursor-pointer"
            [class]="onlyIncidents() ? 'border-[var(--vs-danger)] bg-[var(--vs-danger)]/20 text-[var(--vs-danger)]' : 'border-[var(--vs-border)] text-[var(--vs-muted)] hover:text-[var(--vs-fg)]'"
          >
            Incidents
          </button>
        </div>

        <div class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 pr-0.5 max-h-[420px] lg:max-h-none">
          @if (loading()) {
            <div class="py-8 text-center text-xs text-[var(--vs-muted)]">Loading journeys…</div>
          } @else {
            @for (j of filteredJourneys(); track journeyKey(j)) {
              <button
                type="button"
                (click)="selectJourney(j, true)"
                [vsTooltip]="'Load route and play ' + j.clip_count + ' clip' + (j.clip_count === 1 ? '' : 's') + ' from this journey'"
                class="w-full text-left rounded-lg p-2 border flex items-center gap-2.5 cursor-pointer transition-colors"
                [class]="isSelected(j) ? 'border-[var(--vs-accent)] bg-[var(--vs-surface-alt)]' : 'border-[var(--vs-border)] hover:bg-[var(--vs-surface-alt)]/60'"
              >
                @if (j.preview_clip_id) {
                  <img
                    [src]="'/api/archive/clip/' + j.preview_clip_id + '/thumb'"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    class="w-16 h-10 object-cover rounded bg-black shrink-0"
                  />
                } @else {
                  <div class="w-16 h-10 rounded bg-black/50 shrink-0"></div>
                }
                <div class="min-w-0 flex-1 flex flex-col gap-0.5">
                  <div class="text-xs font-medium truncate">
                    {{ j.start_label || 'Start' }} &rarr; {{ j.end_label || 'End' }}
                  </div>
                  <div class="text-[11px] text-[var(--vs-muted)] flex flex-wrap gap-x-2 gap-y-0.5">
                    <span class="font-mono">{{ j.day }}</span>
                    <span>{{ formatClockHm(j.start_ts) }} &ndash; {{ formatClockHm(j.end_ts) }}</span>
                  </div>
                  <div class="text-[11px] text-[var(--vs-muted)] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>{{ (j.distance_m / 1000).toFixed(1) }} km</span>
                    <span>{{ formatMinutes(j.duration_s) }}</span>
                    <span>{{ Math.round(j.max_speed_mps * 3.6) }} km/h</span>
                    <span>{{ j.clip_count }} {{ j.clip_count === 1 ? 'clip' : 'clips' }}</span>
                    @for (b of journeyAnomalyBadges(j, true); track b.label) {
                      <vs-tag [severity]="b.severity" [value]="b.label" [tooltip]="b.tooltip" />
                    }
                  </div>
                </div>
              </button>
            } @empty {
              <div class="py-8 text-center text-xs text-[var(--vs-muted)]">No GPS journeys found.</div>
            }
          }
        </div>
      </aside>

      <!-- Right: Selected Journey Player, Route Map & Filtered Clips -->
      <section class="lg:col-span-8 min-w-0 flex flex-col gap-4">
        @if (selectedJourney(); as sel) {
          <div class="vs-card px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="min-w-0">
              <div class="font-semibold truncate">
                {{ sel.start_label || 'Start' }} &rarr; {{ sel.end_label || 'End' }}
              </div>
              <div class="text-[11px] text-[var(--vs-muted)] flex flex-wrap gap-x-2.5 gap-y-0.5">
                <span class="font-mono">{{ sel.day }}</span>
                <span>{{ formatClockHm(sel.start_ts) }} &ndash; {{ formatClockHm(sel.end_ts) }}</span>
                <span>{{ (sel.distance_m / 1000).toFixed(1) }} km</span>
                <span>{{ formatMinutes(sel.duration_s) }}</span>
                <span>{{ journeyCaptures().length }} {{ journeyCaptures().length === 1 ? 'video' : 'videos' }}</span>
                @if (loadingDetail()) {
                  <span class="text-sky-400">Loading route…</span>
                }
              </div>
            </div>
            <a
              routerLink="/editor"
              [queryParams]="{ day: sel.day, ts: activeCapture()?.key_ts ?? sel.start_ts }"
              vsTooltip="Open this journey inside the Studio timeline editor"
              class="inline-flex items-center rounded-md border border-[var(--vs-border)] bg-[var(--vs-surface-alt)] px-2.5 py-1 text-xs font-medium hover:border-[var(--vs-accent)] transition-colors"
            >
              Open in Editor
            </a>
          </div>
        }

        <vs-collage-player
          [day]="selectedJourney()?.day ?? null"
          [capture]="activeCapture()"
          [nextCapture]="nextCapture()"
          [journeys]="activeDayDetail()?.journeys ?? []"
          [stops]="activeDayDetail()?.stops ?? []"
          [anomalies]="journeyAnomalies()"
          [selectedJourneyIndex]="selectedJourney()?.index ?? null"
          [playTrigger]="playTrigger()"
          (timeChanged)="currentTs.set($event)"
          (endedNext)="advanceCapture()"
        />

        <div class="vs-card p-3 h-64">
          <vs-journey-map
            [journeys]="activeDayDetail()?.journeys ?? []"
            [stops]="activeDayDetail()?.stops ?? []"
            [anomalies]="journeyAnomalies()"
            [selectedJourneyIndex]="selectedJourney()?.index ?? null"
            [currentTs]="currentTs()"
            (seekTimestamp)="seekByTimestamp($event)"
          />
        </div>

        <div class="flex flex-col gap-2">
          <div class="text-xs font-semibold text-[var(--vs-muted)] uppercase px-1">
            Journey Videos ({{ journeyCaptures().length }})
          </div>
          <vs-archive-capture-list
            [captures]="journeyCaptures()"
            [activeKeyTs]="activeCapture()?.key_ts ?? null"
            (selected)="playClip($event)"
          />
        </div>
      </section>
    </div>
  `,
})
export class JourneysComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);
  readonly vehiclesStore = inject(VehiclesStore);
  @ViewChild(CollagePlayerComponent) private player?: CollagePlayerComponent;

  readonly journeys = signal<JourneyListItemDto[]>([]);
  readonly loading = signal(true);
  readonly loadingDetail = signal(false);
  readonly searchQuery = signal('');
  readonly onlyIncidents = signal(false);
  readonly selectedVehicleId = signal<number | null>(null);
  readonly selectedJourney = signal<JourneyListItemDto | null>(null);
  readonly activeDayDetail = signal<ArchiveDayDetailDto | null>(null);
  readonly activeKeyTs = signal<number | null>(null);
  readonly currentTs = signal<number | null>(null);
  readonly playTrigger = signal(0);

  private readonly dayCache = new Map<string, ArchiveDayDetailDto>();
  private selectSeq = 0;
  private initialDeepLinkHandled = false;

  readonly Math = Math;
  readonly String = String;
  readonly formatClockHm = formatClockHm;
  readonly journeyAnomalyBadges = journeyAnomalyBadges;

  readonly filteredJourneys = computed(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const inc = this.onlyIncidents();
    return this.journeys().filter((j) => {
      if (inc && j.anomaly_count === 0) return false;
      if (!q) return true;
      return `${j.day} ${j.start_label ?? ''} ${j.end_label ?? ''}`.toLowerCase().includes(q);
    });
  });

  readonly journeyCaptures = computed<ArchiveCaptureGroupDto[]>(() => {
    const sel = this.selectedJourney();
    const detail = this.activeDayDetail();
    if (!sel || !detail || detail.day !== sel.day) return [];
    return filterCapturesForJourney(sel, detail.captures);
  });

  private readonly capturePair = computed(() => findActiveAndNextCapture(this.journeyCaptures(), this.activeKeyTs()));
  readonly activeCapture = computed<ArchiveCaptureGroupDto | null>(() => this.capturePair().active);
  readonly nextCapture = computed<ArchiveCaptureGroupDto | null>(() => this.capturePair().next);

  readonly journeyAnomalies = computed(() => this.journeyCaptures().flatMap((c) => c.anomalies));

  async ngOnInit(): Promise<void> {
    void this.vehiclesStore.load();
    await this.loadJourneys();
  }

  journeyKey(j: JourneyListItemDto): string {
    return `${j.day}:${j.index}:${j.start_ts}`;
  }

  isSelected(j: JourneyListItemDto): boolean {
    const cur = this.selectedJourney();
    return Boolean(cur && cur.day === j.day && cur.index === j.index && cur.start_ts === j.start_ts);
  }

  formatMinutes(durationS: number): string {
    const mins = Math.max(1, Math.round(durationS / 60));
    if (mins < 60) return `${mins}m`;
    return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  }

  async selectVehicle(cameraId: number | null): Promise<void> {
    this.selectedVehicleId.set(cameraId);
    this.dayCache.clear();
    this.activeDayDetail.set(null);
    this.selectedJourney.set(null);
    await this.loadJourneys();
  }

  private pickInitialJourney(list: readonly JourneyListItemDto[]): JourneyListItemDto {
    if (this.initialDeepLinkHandled) return list[0];
    this.initialDeepLinkHandled = true;
    const qDay = this.route.snapshot.queryParamMap.get('day');
    if (!qDay) return list[0];
    const qRaw = this.route.snapshot.queryParamMap.get('journey');
    const qIdx = qRaw !== null && /^\d+$/.test(qRaw) ? Number(qRaw) : null;
    return list.find((j) => j.day === qDay && (qIdx === null || j.index === qIdx)) ?? list[0];
  }

  private async loadJourneys(): Promise<void> {
    this.loading.set(true);
    try {
      const params: Record<string, string> = {};
      const cid = this.selectedVehicleId();
      if (cid) params['camera_id'] = String(cid);
      const res = await firstValueFrom(
        this.http.get<{ total: number; journeys: JourneyListItemDto[] }>('/api/archive/journeys', { params }),
      );
      this.journeys.set(res.journeys);
      if (res.journeys.length > 0) {
        await this.selectJourney(this.pickInitialJourney(res.journeys), false);
      }
      void this.resolveLabelsBackground(res.journeys);
    } finally {
      this.loading.set(false);
    }
  }

  private async resolveLabelsBackground(list: readonly JourneyListItemDto[]): Promise<void> {
    const { changed, items } = await resolveMissingJourneyLabels(this.http, list, 8);
    if (!changed) return;
    this.journeys.set(items);
    const cur = this.selectedJourney();
    if (cur) {
      const updated = items.find((j) => j.day === cur.day && j.index === cur.index && j.start_ts === cur.start_ts);
      if (updated) this.selectedJourney.set(updated);
    }
  }

  async selectJourney(j: JourneyListItemDto, autoPlay = true): Promise<void> {
    const seq = ++this.selectSeq;
    this.selectedJourney.set(j);
    let detail = this.dayCache.get(j.day);
    if (!detail) {
      this.loadingDetail.set(true);
      try {
        const params: Record<string, string> = {};
        const cid = this.selectedVehicleId();
        if (cid) params['camera_id'] = String(cid);
        detail = await firstValueFrom(
          this.http.get<ArchiveDayDetailDto>(`/api/archive/day/${encodeURIComponent(j.day)}`, { params }),
        );
        if (seq !== this.selectSeq) return;
        this.dayCache.set(j.day, detail);
      } finally {
        if (seq === this.selectSeq) this.loadingDetail.set(false);
      }
    }
    this.activeDayDetail.set(detail);
    const caps = filterCapturesForJourney(j, detail.captures);
    const full = detail.journeys.find((x) => x.index === j.index);
    const startKey = resolveJourneyStartCaptureKey(full ?? j, caps) ?? caps[0]?.key_ts ?? null;
    this.activeKeyTs.set(startKey);
    this.currentTs.set(startKey);
    if (autoPlay && startKey !== null) {
      this.playTrigger.update((n) => n + 1);
      if (typeof window !== 'undefined' && window.innerWidth < 1024) {
        this.player?.scrollIntoView();
      }
    }
  }

  playClip(keyTs: number): void {
    this.activeKeyTs.set(keyTs);
    this.currentTs.set(keyTs);
    this.playTrigger.update((n) => n + 1);
  }

  seekByTimestamp(ts: number): void {
    applySeekTimestamp(this.journeyCaptures(), ts, (k) => this.activeKeyTs.set(k), (t) => this.currentTs.set(t));
  }

  advanceCapture(): void {
    const next = this.nextCapture();
    if (next) this.activeKeyTs.set(next.key_ts);
  }
}
