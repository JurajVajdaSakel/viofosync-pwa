import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, ViewChild, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  ArchiveCaptureGroupDto,
  ArchiveDayCardDto,
  ArchiveDayDetailDto,
  ArchiveJourneyDto,
  CameraVehicleDto,
} from '@viofosync/shared';
import { CollagePlayerComponent } from '../player/collage-player.component';
import { ArchiveCaptureListComponent } from './archive-capture-list.component';
import { ArchiveDaySidebarComponent } from './archive-day-sidebar.component';
import { ArchiveJourneysPanelComponent } from './archive-journeys-panel.component';
import { ArchiveSearchPanelComponent } from './archive-search-panel.component';
import { JourneyMapComponent } from './journey-map.component';

@Component({
  selector: 'vs-archive',
  imports: [
    ArchiveCaptureListComponent,
    ArchiveDaySidebarComponent,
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
        <div class="lg:col-span-3">
          <vs-archive-day-sidebar
            [days]="days()"
            [selectedDay]="selectedDay()"
            [showDriving]="showDriving()"
            [showParking]="showParking()"
            [showRo]="showRo()"
            [vehicles]="vehicles()"
            [selectedVehicleId]="selectedVehicleId()"
            (daySelected)="selectDay($event)"
            (vehicleSelected)="selectVehicle($event)"
            (toggleDriving)="toggleFilter('driving')"
            (toggleParking)="toggleFilter('parking')"
            (toggleRo)="toggleFilter('ro')"
          />
        </div>

        <div class="lg:col-span-9 flex flex-col gap-4 min-w-0">
          <vs-collage-player
            [day]="selectedDay()"
            [capture]="activeCapture()"
            [nextCapture]="nextCapture()"
            [journeys]="dayDetail()?.journeys ?? []"
            [stops]="dayDetail()?.stops ?? []"
            [anomalies]="allDayAnomalies()"
            [selectedJourneyIndex]="selectedJourneyIndex()"
            [playTrigger]="playTrigger()"
            (timeChanged)="currentTs.set($event)"
            (endedNext)="advanceCapture()"
          />

          <div class="grid md:grid-cols-12 gap-4">
            <div class="md:col-span-7 vs-card p-3 h-72">
              <vs-journey-map
                [journeys]="dayDetail()?.journeys ?? []"
                [stops]="dayDetail()?.stops ?? []"
                [anomalies]="allDayAnomalies()"
                [selectedJourneyIndex]="selectedJourneyIndex()"
                [currentTs]="currentTs()"
                (seekTimestamp)="seekByTimestamp($event)"
              />
            </div>

            <div class="md:col-span-5">
              <vs-archive-journeys-panel
                [journeys]="dayDetail()?.journeys ?? []"
                [selectedIndex]="selectedJourneyIndex()"
                (journeySelected)="selectedJourneyIndex.set($event)"
                (journeyPlayed)="playJourney($event)"
                (labelsUpdated)="updateJourneyLabels($event)"
              />
            </div>
          </div>

          <vs-archive-capture-list
            [captures]="captures()"
            [activeKeyTs]="activeCapture()?.key_ts ?? null"
            (selected)="activeKeyTs.set($event)"
          />
        </div>
      </div>
    </div>
  `,
})
export class ArchiveComponent implements OnInit {
  private readonly http = inject(HttpClient);
  @ViewChild(CollagePlayerComponent) private player?: CollagePlayerComponent;

  readonly days = signal<ArchiveDayCardDto[]>([]);
  readonly selectedDay = signal<string | null>(null);
  readonly dayDetail = signal<ArchiveDayDetailDto | null>(null);
  readonly activeKeyTs = signal<number | null>(null);
  readonly currentTs = signal<number | null>(null);
  readonly selectedJourneyIndex = signal<number | null>(null);
  readonly playTrigger = signal(0);
  readonly showDriving = signal(true);
  readonly showParking = signal(true);
  readonly showRo = signal(true);
  readonly scanning = signal(false);
  readonly vehicles = signal<CameraVehicleDto[]>([]);
  readonly selectedVehicleId = signal<number | null>(null);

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
    try {
      const res = await firstValueFrom(this.http.get<{ cameras: CameraVehicleDto[] }>('/api/cameras'));
      this.vehicles.set(res.cameras);
    } catch {
      this.vehicles.set([]);
    }
    await this.loadDays();
  }

  async selectVehicle(cameraId: number | null): Promise<void> {
    this.selectedVehicleId.set(cameraId);
    this.selectedDay.set(null);
    await this.loadDays();
  }

  private archiveFilterParams(): Record<string, string> {
    const params: Record<string, string> = {
      driving: String(this.showDriving()),
      parking: String(this.showParking()),
      ro: String(this.showRo()),
    };
    const cid = this.selectedVehicleId();
    if (cid) params['camera_id'] = String(cid);
    return params;
  }

  async loadDays(): Promise<void> {
    const res = await firstValueFrom(
      this.http.get<{ days: ArchiveDayCardDto[] }>('/api/archive/days', { params: this.archiveFilterParams() }),
    );
    this.days.set(res.days);
    if (!this.selectedDay() && res.days.length > 0) {
      await this.selectDay(res.days[0].day);
    }
  }

  async toggleFilter(kind: 'driving' | 'parking' | 'ro'): Promise<void> {
    if (kind === 'driving') this.showDriving.update((v) => !v);
    if (kind === 'parking') this.showParking.update((v) => !v);
    if (kind === 'ro') this.showRo.update((v) => !v);
    await this.loadDays();
  }

  async selectDay(day: string): Promise<void> {
    this.selectedDay.set(day);
    this.selectedJourneyIndex.set(null);
    const detail = await firstValueFrom(
      this.http.get<ArchiveDayDetailDto>(`/api/archive/day/${encodeURIComponent(day)}`, {
        params: this.archiveFilterParams(),
      }),
    );
    this.dayDetail.set(detail);
    const firstKey = detail.captures[0]?.key_ts ?? null;
    this.activeKeyTs.set(firstKey);
    this.currentTs.set(firstKey);
  }

  updateJourneyLabels(journeys: ArchiveJourneyDto[]): void {
    const detail = this.dayDetail();
    if (detail) this.dayDetail.set({ ...detail, journeys });
  }

  playJourney(j: ArchiveJourneyDto): void {
    this.selectedJourneyIndex.set(j.index);
    const caps = this.captures();
    const targetKey =
      j.capture_keys[0] ??
      caps.find((c) => c.key_ts + c.duration_s >= j.start_ts)?.key_ts ??
      caps[0]?.key_ts ??
      null;
    if (targetKey !== null) {
      this.activeKeyTs.set(targetKey);
      this.currentTs.set(targetKey);
      this.playTrigger.update((n) => n + 1);
      this.player?.scrollIntoView();
    }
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
