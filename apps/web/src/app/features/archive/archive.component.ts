import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, ViewChild, computed, effect, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import type {
  ArchiveCaptureGroupDto,
  ArchiveDayCardDto,
  ArchiveDayDetailDto,
  ArchiveJourneyDto,
} from '@viofosync/shared';
import { VehiclesStore } from '../../core/vehicles.store';
import { WsProgressService } from '../../core/ws-progress.service';
import { VsMessageComponent } from '../../shared/ui';
import { CollagePlayerComponent } from '../player/collage-player.component';
import { ArchiveCaptureListComponent, type ArchiveBatchAction } from './archive-capture-list.component';
import { ArchiveDaySidebarComponent } from './archive-day-sidebar.component';
import { ArchiveJourneysPanelComponent } from './archive-journeys-panel.component';
import { ArchiveSearchPanelComponent } from './archive-search-panel.component';
import { JourneyMapComponent } from './journey-map.component';
import {
  applySeekTimestamp,
  findActiveAndNextCapture,
  resolveJourneyStartCaptureKey,
} from './map-types';

@Component({
  selector: 'vs-archive',
  imports: [
    ArchiveCaptureListComponent,
    ArchiveDaySidebarComponent,
    ArchiveJourneysPanelComponent,
    ArchiveSearchPanelComponent,
    CollagePlayerComponent,
    JourneyMapComponent,
    VsMessageComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-[1600px] mx-auto flex flex-col gap-4">
      <vs-archive-search-panel
        [scanning]="scanning()"
        (hitSelected)="openSearchHit($event.day, $event.keyTs)"
        (rescanRequested)="rescan()"
      />

      @if (batchNotice()) {
        <vs-message severity="info">{{ batchNotice() }}</vs-message>
      }

      <div class="grid lg:grid-cols-12 gap-4">
        <div class="lg:col-span-3">
          <vs-archive-day-sidebar
            [days]="visibleDays()"
            [selectedDay]="selectedDay()"
            [showDriving]="showDriving()"
            [showParking]="showParking()"
            [showRo]="showRo()"
            [onlyIncidents]="onlyIncidents()"
            [vehicles]="vehiclesStore.vehicles()"
            [selectedVehicleId]="selectedVehicleId()"
            (daySelected)="selectDay($event)"
            (vehicleSelected)="selectVehicle($event)"
            (toggleDriving)="toggleFilter('driving')"
            (toggleParking)="toggleFilter('parking')"
            (toggleRo)="toggleFilter('ro')"
            (toggleIncidents)="onlyIncidents.update((v) => !v)"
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
            [captures]="visibleCaptures()"
            [activeKeyTs]="activeCapture()?.key_ts ?? null"
            [selectedKeys]="selectedCaptureKeys()"
            (selected)="activeKeyTs.set($event)"
            (toggleSelect)="toggleCaptureSelect($event)"
            (batchAction)="handleBatchAction($event)"
          />
        </div>
      </div>
    </div>
  `,
})
export class ArchiveComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly ws = inject(WsProgressService);
  readonly vehiclesStore = inject(VehiclesStore);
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
  readonly onlyIncidents = signal(false);
  readonly scanning = signal(false);
  readonly selectedVehicleId = signal<number | null>(null);
  readonly selectedCaptureKeys = signal<Set<number>>(new Set());
  readonly batchNotice = signal<string | null>(null);

  readonly captures = computed(() => this.dayDetail()?.captures ?? []);
  readonly visibleDays = computed(() =>
    this.onlyIncidents()
      ? this.days().filter((d) => d.anomaly_count > 0 || d.ro_count > 0)
      : this.days(),
  );
  readonly visibleCaptures = computed(() =>
    this.onlyIncidents()
      ? this.captures().filter((c) => c.anomalies.length > 0 || c.kind === 'ro')
      : this.captures(),
  );
  private readonly capturePair = computed(() => findActiveAndNextCapture(this.captures(), this.activeKeyTs()));
  readonly activeCapture = computed<ArchiveCaptureGroupDto | null>(() => this.capturePair().active);
  readonly nextCapture = computed<ArchiveCaptureGroupDto | null>(() => this.capturePair().next);
  readonly allDayAnomalies = computed(() => this.captures().flatMap((c) => c.anomalies));

  constructor() {
    effect(() => {
      const ver = this.ws.archiveVersion();
      if (ver > 0) {
        void this.loadDays();
        const day = this.selectedDay();
        if (day) void this.refreshDaySilent(day);
      }
    });
  }

  private parseInitialQuery(): { day: string | null; ts: number | null } {
    const qDay = this.route.snapshot.queryParamMap.get('day');
    const qTsRaw = this.route.snapshot.queryParamMap.get('ts');
    const ts = qTsRaw !== null && qTsRaw !== '' ? Number(qTsRaw) : null;
    return {
      day: qDay && /^\d{4}-\d{2}-\d{2}$/.test(qDay) ? qDay : null,
      ts: ts !== null && Number.isFinite(ts) ? ts : null,
    };
  }

  async ngOnInit(): Promise<void> {
    void this.vehiclesStore.load();
    const { day, ts } = this.parseInitialQuery();
    await this.loadDays(day);
    if (ts !== null && this.captures().length > 0) this.seekByTimestamp(ts);
  }

  async selectVehicle(cameraId: number | null): Promise<void> {
    this.selectedVehicleId.set(cameraId);
    this.selectedDay.set(null);
    this.selectedCaptureKeys.set(new Set());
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

  async loadDays(preferredDay: string | null = null): Promise<void> {
    const res = await firstValueFrom(
      this.http.get<{ days: ArchiveDayCardDto[] }>('/api/archive/days', { params: this.archiveFilterParams() }),
    );
    this.days.set(res.days);
    if (this.selectedDay()) return;
    const target = preferredDay ?? res.days[0]?.day ?? null;
    if (target) await this.selectDay(target);
  }

  async toggleFilter(kind: 'driving' | 'parking' | 'ro'): Promise<void> {
    if (kind === 'driving') this.showDriving.update((v) => !v);
    if (kind === 'parking') this.showParking.update((v) => !v);
    if (kind === 'ro') this.showRo.update((v) => !v);
    await this.loadDays();
  }

  private async refreshDaySilent(day: string): Promise<void> {
    try {
      const detail = await firstValueFrom(
        this.http.get<ArchiveDayDetailDto>(`/api/archive/day/${encodeURIComponent(day)}`, {
          params: this.archiveFilterParams(),
        }),
      );
      if (this.selectedDay() === day) this.dayDetail.set(detail);
    } catch {
      // Non-fatal
    }
  }

  async selectDay(day: string): Promise<void> {
    this.selectedDay.set(day);
    this.selectedJourneyIndex.set(null);
    this.selectedCaptureKeys.set(new Set());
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

  toggleCaptureSelect(keyTs: number): void {
    this.selectedCaptureKeys.update((prev) => {
      const next = new Set(prev);
      if (next.has(keyTs)) next.delete(keyTs);
      else next.add(keyTs);
      return next;
    });
  }

  async handleBatchAction(action: ArchiveBatchAction): Promise<void> {
    if (action === 'clear') {
      this.selectedCaptureKeys.set(new Set());
      return;
    }
    const keys = this.selectedCaptureKeys();
    const selectedCaps = this.captures().filter((c) => keys.has(c.key_ts));
    if (selectedCaps.length === 0) return;
    const clipIds = selectedCaps.flatMap((c) => Object.values(c.slots).map((s) => s?.id).filter((id): id is number => Boolean(id)));
    const day = this.selectedDay();

    if (action === 'editor' && day) {
      const minTs = Math.min(...selectedCaps.map((c) => c.key_ts));
      await this.router.navigate(['/editor'], { queryParams: { day, ts: minTs } });
      return;
    }
    if (action === 'lock' || action === 'unlock') {
      const res = await firstValueFrom(this.http.post<{ updated: number }>('/api/archive/clips/lock', { clip_ids: clipIds, locked: action === 'lock' }));
      this.batchNotice.set(`${action === 'lock' ? 'Locked' : 'Unlocked'} ${res.updated} clip(s).`);
      if (day) await this.refreshDaySilent(day);
      return;
    }
    if (action === 'delete') {
      if (!window.confirm(`Delete ${clipIds.length} clip(s) from ${selectedCaps.length} capture(s)? Locked clips are refused.`)) return;
      const res = await firstValueFrom(this.http.post<{ deleted: number; refused: number }>('/api/archive/clips/delete', { clip_ids: clipIds }));
      this.batchNotice.set(`Deleted ${res.deleted} clip(s); refused ${res.refused}.`);
      this.selectedCaptureKeys.set(new Set());
      await this.loadDays();
      if (day) await this.refreshDaySilent(day);
      return;
    }
    if (action === 'proxy') {
      let built = 0;
      for (const cap of selectedCaps) {
        const primaryId = cap.slots.front?.id ?? Object.values(cap.slots)[0]?.id;
        if (!primaryId) continue;
        try {
          const res = await firstValueFrom(this.http.post<{ has_proxy: boolean }>(`/api/archive/clip/${primaryId}/proxy`, {}));
          if (res.has_proxy) built += 1;
        } catch {
          // Continue batch
        }
      }
      this.batchNotice.set(`Built ${built} 540p scrub proxy file(s).`);
      if (day) await this.refreshDaySilent(day);
    }
  }

  updateJourneyLabels(journeys: ArchiveJourneyDto[]): void {
    const detail = this.dayDetail();
    if (detail) this.dayDetail.set({ ...detail, journeys });
  }

  playJourney(j: ArchiveJourneyDto): void {
    this.selectedJourneyIndex.set(j.index);
    const targetKey = resolveJourneyStartCaptureKey(j, this.captures());
    if (targetKey !== null) {
      this.activeKeyTs.set(targetKey);
      this.currentTs.set(targetKey);
      this.playTrigger.update((n) => n + 1);
      this.player?.scrollIntoView();
    }
  }

  seekByTimestamp(ts: number): void {
    applySeekTimestamp(this.captures(), ts, (k) => this.activeKeyTs.set(k), (t) => this.currentTs.set(t));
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
