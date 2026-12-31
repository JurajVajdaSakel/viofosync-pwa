import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import {
  getExportPresetSpec,
  journeyAnomalyBadges,
  type DashboardDto,
  type DashboardIncidentItemDto,
  type ExportJobDto,
  type ItemProgressPayload,
} from '@viofosync/shared';
import { apiErrorMsg, formatBytes, formatClockHm, formatTime } from '../../core/format';
import { VehiclesStore } from '../../core/vehicles.store';
import { WsProgressService } from '../../core/ws-progress.service';
import {
  VsButtonComponent,
  VsIconComponent,
  VsMessageComponent,
  VsProgressComponent,
  VsTagComponent,
  VsTooltipDirective,
} from '../../shared/ui';
import { resolveMissingJourneyLabels } from '../archive/journey-labels';
import { JourneyMapComponent } from '../archive/journey-map.component';
import {
  applyResolvedJourneyLabels,
  buildAttentionItems,
  exportStateSeverity,
  formatDistance,
  formatDurationShort,
  formatRelativeTime,
  formatSpeed,
  incidentBadge,
  isStorageOverThreshold,
} from './dashboard-helpers';
import { DashboardKpiStripComponent } from './dashboard-kpi-strip.component';

@Component({
  selector: 'vs-dashboard',
  imports: [
    FormsModule,
    RouterLink,
    DashboardKpiStripComponent,
    JourneyMapComponent,
    VsButtonComponent,
    VsIconComponent,
    VsMessageComponent,
    VsProgressComponent,
    VsTagComponent,
    VsTooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-[1600px] mx-auto flex flex-col gap-4">
      <!-- Page header -->
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-xl font-semibold">Dashboard</h1>
          <p class="text-xs text-[var(--vs-muted)]">Live dashcam status, recent journeys, incidents, storage, and exports</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          @if (vehiclesStore.vehicles().length > 1) {
            <select
              [ngModel]="selectedVehicleId()"
              (ngModelChange)="selectVehicle($event)"
              class="vs-select max-w-[180px]"
              vsTooltip="Scope dashboard metrics by vehicle"
              aria-label="Filter dashboard by vehicle"
            >
              <option [ngValue]="null">All vehicles</option>
              @for (v of vehiclesStore.vehicles(); track v.id) {
                <option [ngValue]="v.id">{{ v.name }}</option>
              }
            </select>
          }
          <vs-button
            label="Refresh"
            icon="refresh"
            size="sm"
            severity="secondary"
            [loading]="loading()"
            tooltip="Reload dashboard metrics"
            (clicked)="loadDashboard(false)"
          />
        </div>
      </div>

      @if (notice()) {
        <vs-message severity="info">{{ notice() }}</vs-message>
      }

      @if (error()) {
        <vs-message severity="error">{{ error() }}</vs-message>
      }

      <!-- Conditional Attention Banner -->
      @if (attentionItems().length > 0) {
        <div class="vs-card border-[var(--vs-warn)]/50 bg-amber-500/10 p-3 flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-start gap-2.5 min-w-0">
            <vs-icon name="alert" [size]="16" class="text-[var(--vs-warn)] mt-0.5 shrink-0" />
            <div class="flex flex-col gap-0.5 min-w-0 text-xs">
              <div class="font-semibold text-[var(--vs-fg)]">Attention needed</div>
              <div class="flex flex-wrap gap-x-3 gap-y-0.5 text-[var(--vs-fg)]/85">
                @for (item of attentionItems(); track item) {
                  <span>{{ item }}</span>
                }
              </div>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2 shrink-0">
            @if ((data()?.queue?.failed_count ?? 0) > 0) {
              <vs-button
                label="Retry Failed"
                icon="refresh"
                size="xs"
                severity="danger"
                [loading]="retrying()"
                (clicked)="retryFailed()"
              />
            }
            @if (ws.syncError()) {
              <a routerLink="/logs" class="text-xs font-medium text-[var(--vs-accent)] hover:underline">View Logs</a>
            }
            @if (storageOverThreshold()) {
              <a routerLink="/settings" class="text-xs font-medium text-[var(--vs-accent)] hover:underline">Storage Settings</a>
            }
          </div>
        </div>
      }

      @if (loading() && !data()) {
        <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          @for (_ of [1, 2, 3, 4]; track _) {
            <div class="vs-card p-4 h-28 animate-pulse bg-[var(--vs-surface-alt)]/40"></div>
          }
        </div>
      } @else if (data(); as d) {
        <vs-dashboard-kpi-strip
          [dashboard]="d"
          [sync]="ws.syncStatus()"
          [activeProgress]="activeProgress()"
          [retrying]="retrying()"
          [prioritizing]="prioritizing()"
          (retryFailed)="retryFailed()"
          (prioritizeRecent)="prioritizeRecent()"
        />

        <!-- Row 1: Recent Journeys & Latest Route | Recent Incidents & Protected Clips -->
        <div class="grid lg:grid-cols-12 gap-4">
          <section class="lg:col-span-7 vs-card p-3 flex flex-col gap-3 min-w-0">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <vs-icon name="map" [size]="15" class="text-[var(--vs-accent)]" />
                <h2 class="text-sm font-semibold">Recent Journeys</h2>
                <vs-tag severity="secondary" [value]="d.recent_journeys.length" />
              </div>
              <a routerLink="/journeys" class="text-xs font-medium text-[var(--vs-accent)] hover:underline">All Journeys</a>
            </div>

            @if (d.latest_journey_map; as map) {
              <div class="relative h-52 w-full rounded-lg overflow-hidden">
                <vs-journey-map
                  [journeys]="[map.journey]"
                  [stops]="map.stops"
                  [anomalies]="map.anomalies"
                  [selectedJourneyIndex]="map.journey.index"
                  (seekTimestamp)="openJourney(map.day, map.journey.index)"
                />
                <div class="absolute bottom-2 left-2 right-2 z-20 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-950/80 px-2.5 py-1.5 text-[11px] text-white backdrop-blur-sm border border-white/15">
                  <div class="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span class="font-medium truncate max-w-[260px]">
                      {{ map.journey.start_label || 'Start' }} &rarr; {{ map.journey.end_label || 'End' }}
                    </span>
                    <span class="text-white/75 tabular-nums">{{ formatDistance(map.journey.distance_m, d.distance_units) }}</span>
                    <span class="text-white/75 tabular-nums">{{ formatDurationShort(map.journey.duration_s) }}</span>
                  </div>
                  <a
                    routerLink="/journeys"
                    [queryParams]="{ day: map.day, journey: map.journey.index }"
                    class="text-sky-300 hover:underline font-medium shrink-0"
                  >
                    Open
                  </a>
                </div>
              </div>
            } @else {
              <div class="h-32 rounded-lg border border-dashed border-[var(--vs-border)] flex items-center justify-center text-xs text-[var(--vs-muted)]">
                No GPS route available yet for the mini-map.
              </div>
            }

            <div class="flex flex-col gap-2">
              @for (j of d.recent_journeys; track j.day + ':' + j.index + ':' + j.start_ts) {
                <div
                  class="rounded-lg border border-[var(--vs-border)] p-2 flex items-center gap-2.5 hover:bg-[var(--vs-surface-alt)]/60 transition-colors"
                >
                  <button
                    type="button"
                    (click)="openJourney(j.day, j.index)"
                    class="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                    vsTooltip="Open this journey in the Journeys player"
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
                      <div class="w-16 h-10 rounded bg-[var(--vs-surface-alt)] shrink-0"></div>
                    }
                    <div class="min-w-0 flex-1 flex flex-col gap-0.5">
                      <div class="text-xs font-medium truncate">
                        {{ j.start_label || 'Start' }} &rarr; {{ j.end_label || 'End' }}
                      </div>
                      <div class="text-[11px] text-[var(--vs-muted)] flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                        <span class="font-mono">{{ j.day }}</span>
                        <span>{{ formatClockHm(j.start_ts) }} &ndash; {{ formatClockHm(j.end_ts) }}</span>
                        <span>{{ formatDistance(j.distance_m, d.distance_units) }}</span>
                        <span>{{ formatDurationShort(j.duration_s) }}</span>
                        <span>{{ formatSpeed(j.max_speed_mps, d.distance_units) }}</span>
                        <span>{{ j.clip_count }} {{ j.clip_count === 1 ? 'clip' : 'clips' }}</span>
                        @for (b of journeyAnomalyBadges(j, true); track b.label) {
                          <vs-tag [severity]="b.severity" [value]="b.label" [tooltip]="b.tooltip" />
                        }
                      </div>
                    </div>
                  </button>
                  <a
                    routerLink="/editor"
                    [queryParams]="{ day: j.day, ts: j.start_ts }"
                    class="shrink-0 rounded-md border border-[var(--vs-border)] bg-[var(--vs-surface-alt)] px-2 py-1 text-[11px] font-medium hover:border-[var(--vs-accent)] transition-colors"
                    vsTooltip="Open this journey in the Studio editor"
                  >
                    Edit
                  </a>
                </div>
              } @empty {
                <div class="py-6 text-center text-xs text-[var(--vs-muted)]">No GPS journeys recorded yet.</div>
              }
            </div>
          </section>

          <section class="lg:col-span-5 vs-card p-3 flex flex-col gap-3 min-w-0">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <vs-icon name="alert" [size]="15" class="text-[var(--vs-warn)]" />
                <h2 class="text-sm font-semibold">Recent Incidents &amp; Protected</h2>
                <vs-tag severity="secondary" [value]="d.recent_incidents.length" />
              </div>
              <a routerLink="/archive" class="text-xs font-medium text-[var(--vs-accent)] hover:underline">Open Archive</a>
            </div>

            <div class="flex flex-col gap-2 flex-1">
              @for (item of d.recent_incidents; track item.clip_id + ':' + item.ts) {
                <div class="rounded-lg border border-[var(--vs-border)] p-2 flex items-center gap-2.5">
                  <img
                    [src]="'/api/archive/clip/' + item.clip_id + '/thumb'"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    class="w-16 h-10 object-cover rounded bg-black shrink-0"
                  />
                  <div class="min-w-0 flex-1 flex flex-col gap-1">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <vs-tag [severity]="badgeFor(item).severity" [value]="badgeFor(item).label" />
                      @if (item.is_ro && item.kind !== 'ro') {
                        <vs-tag severity="danger" value="RO" />
                      }
                      @if (item.locked && item.kind !== 'locked') {
                        <vs-icon name="lock" [size]="11" class="text-[var(--vs-warn)]" vsTooltip="Locked against auto-eviction" />
                      }
                    </div>
                    <div class="text-[11px] text-[var(--vs-muted)] flex flex-wrap gap-x-2 gap-y-0.5 truncate">
                      <span>{{ formatTime(item.ts) }}</span>
                      @if (item.place_label) {
                        <span class="truncate">{{ item.place_label }}</span>
                      }
                    </div>
                  </div>
                  <div class="flex flex-col sm:flex-row items-end sm:items-center gap-1 shrink-0">
                    <a
                      routerLink="/archive"
                      [queryParams]="{ day: item.day, ts: item.ts }"
                      class="rounded-md border border-[var(--vs-border)] bg-[var(--vs-surface-alt)] px-2 py-1 text-[11px] font-medium hover:border-[var(--vs-accent)] transition-colors"
                    >
                      Open
                    </a>
                    <a
                      routerLink="/editor"
                      [queryParams]="{ day: item.day, ts: item.ts }"
                      class="rounded-md border border-[var(--vs-border)] bg-[var(--vs-surface-alt)] px-2 py-1 text-[11px] font-medium hover:border-[var(--vs-accent)] transition-colors"
                    >
                      Edit
                    </a>
                  </div>
                </div>
              } @empty {
                <div class="flex-1 min-h-[140px] flex items-center justify-center rounded-lg border border-dashed border-[var(--vs-border)] p-6 text-center text-xs text-[var(--vs-muted)]">
                  No recent incidents recorded.
                </div>
              }
            </div>
          </section>
        </div>

        <!-- Row 2: Recent & Active Exports | Vehicles & System Health -->
        <div class="grid lg:grid-cols-12 gap-4">
          <section class="lg:col-span-7 vs-card p-3 flex flex-col gap-3 min-w-0">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <vs-icon name="download" [size]="15" class="text-[var(--vs-accent)]" />
                <h2 class="text-sm font-semibold">Recent &amp; Active Exports</h2>
                <vs-tag severity="secondary" [value]="d.recent_exports.length" />
              </div>
              <a routerLink="/exports" class="text-xs font-medium text-[var(--vs-accent)] hover:underline">All Exports</a>
            </div>

            <div class="flex flex-col gap-2">
              @for (job of d.recent_exports; track job.id) {
                <div class="rounded-lg border border-[var(--vs-border)] p-2.5 flex flex-col gap-1.5">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2 min-w-0 flex-1">
                      <span class="text-xs font-medium truncate">{{ job.title || presetLabel(job.preset) }}</span>
                      <vs-tag severity="secondary" [value]="presetLabel(job.preset)" />
                      <vs-tag [severity]="exportSeverity(job)" [value]="exportState(job)" />
                    </div>
                    <div class="flex items-center gap-2 shrink-0 text-[11px] text-[var(--vs-muted)] tabular-nums">
                      @if (job.output_bytes) {
                        <span>{{ formatBytes(job.output_bytes) }}</span>
                      }
                      @if (job.state === 'done') {
                        <a
                          [href]="'/api/exports/' + job.id + '/file'"
                          class="rounded-md border border-[var(--vs-accent)]/50 bg-[var(--vs-accent)]/15 px-2 py-0.5 text-[11px] font-medium text-[var(--vs-accent)] hover:bg-[var(--vs-accent)]/25"
                        >
                          Download
                        </a>
                      }
                    </div>
                  </div>
                  @if (exportState(job) === 'running' || exportState(job) === 'queued') {
                    <div class="flex items-center gap-2">
                      <vs-progress class="flex-1" [value]="exportPct(job)" />
                      <span class="text-[11px] text-[var(--vs-muted)] tabular-nums w-9 text-right">{{ exportPct(job) }}%</span>
                    </div>
                  }
                </div>
              } @empty {
                <div class="py-6 text-center text-xs text-[var(--vs-muted)]">No exports created yet.</div>
              }
            </div>
          </section>

          <section class="lg:col-span-5 vs-card p-3 flex flex-col gap-3 min-w-0">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <vs-icon name="car" [size]="15" class="text-[var(--vs-accent)]" />
                <h2 class="text-sm font-semibold">Vehicles &amp; System Health</h2>
              </div>
              <a routerLink="/camera" class="text-xs font-medium text-[var(--vs-accent)] hover:underline">Manage</a>
            </div>

            <!-- Vehicle profiles -->
            <div class="flex flex-col gap-1.5">
              @for (v of vehiclesStore.vehicles(); track v.id) {
                <div class="rounded-lg border border-[var(--vs-border)] px-2.5 py-2 flex items-center justify-between gap-2 text-xs">
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="h-2.5 w-2.5 rounded-full shrink-0" [style.background]="v.color"></span>
                    <span class="font-medium truncate">{{ v.name }}</span>
                    @if (v.plate) {
                      <span class="font-mono text-[11px] text-[var(--vs-muted)] shrink-0">{{ v.plate }}</span>
                    }
                  </div>
                  @if (v.is_default) {
                    <vs-tag severity="success" value="Active" />
                  } @else {
                    <vs-button label="Switch" size="xs" severity="secondary" (clicked)="activateVehicle(v.id)" />
                  }
                </div>
              } @empty {
                <div class="rounded-lg border border-dashed border-[var(--vs-border)] px-3 py-2 text-xs text-[var(--vs-muted)]">
                  No vehicle profiles configured. <a routerLink="/camera" class="text-[var(--vs-accent)] hover:underline">Add one</a>.
                </div>
              }
            </div>

            <!-- System Pulse -->
            <div class="border-t border-[var(--vs-border)] pt-2.5 flex flex-col gap-1.5 text-xs">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[var(--vs-muted)]">Sync Worker</span>
                <span class="font-medium capitalize">{{ ws.syncStatus().state || 'idle' }} · {{ formatRelativeTime(ws.syncStatus().last_cycle_at) }}</span>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-[var(--vs-muted)]">MQTT Broker</span>
                <vs-tag
                  [severity]="d.mqtt_enabled ? (d.mqtt.state === 'connected' ? 'success' : 'warn') : 'secondary'"
                  [value]="d.mqtt_enabled ? d.mqtt.state : 'Disabled'"
                />
              </div>
              <a
                routerLink="/logs"
                class="flex items-center justify-between gap-2 rounded-md px-1 py-0.5 -mx-1 hover:bg-[var(--vs-surface-alt)] transition-colors"
              >
                <span class="text-[var(--vs-muted)]">Logs (24h)</span>
                <div class="flex items-center gap-1.5">
                  <vs-tag [severity]="d.logs.warn_count_24h > 0 ? 'warn' : 'secondary'" [value]="d.logs.warn_count_24h + ' warn'" />
                  <vs-tag [severity]="d.logs.error_count_24h > 0 ? 'danger' : 'secondary'" [value]="d.logs.error_count_24h + ' error'" />
                </div>
              </a>
              @if (d.logs.latest_error; as latestErr) {
                <div class="rounded-md bg-rose-500/10 border border-rose-500/30 px-2 py-1 text-[11px] text-[var(--vs-danger)] truncate" [title]="latestErr.message">
                  {{ latestErr.message }}
                </div>
              }
            </div>

            <!-- Quick Actions -->
            <div class="mt-auto border-t border-[var(--vs-border)] pt-2.5 flex flex-wrap items-center gap-2">
              <a
                routerLink="/queue"
                class="inline-flex items-center gap-1 rounded-lg border border-[var(--vs-border)] bg-[var(--vs-surface-alt)] px-2.5 py-1.5 text-xs font-medium hover:border-[var(--vs-accent)] transition-colors"
              >
                <vs-icon name="upload" [size]="12" />
                <span>Import Clips</span>
              </a>
              <a
                routerLink="/camera"
                class="inline-flex items-center gap-1 rounded-lg border border-[var(--vs-border)] bg-[var(--vs-surface-alt)] px-2.5 py-1.5 text-xs font-medium hover:border-[var(--vs-accent)] transition-colors"
              >
                <vs-icon name="camera" [size]="12" />
                <span>Live Viewfinder</span>
              </a>
              <vs-button
                label="Rescan Archive"
                icon="refresh"
                size="xs"
                severity="secondary"
                [loading]="rescanning()"
                tooltip="Re-scan recordings folder and refresh index"
                (clicked)="rescanArchive()"
              />
            </div>
          </section>
        </div>
      }
    </div>
  `,
})
export class DashboardComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  readonly ws = inject(WsProgressService);
  readonly vehiclesStore = inject(VehiclesStore);

  readonly data = signal<DashboardDto | null>(null);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  readonly selectedVehicleId = signal<number | null>(null);
  readonly retrying = signal(false);
  readonly prioritizing = signal(false);
  readonly rescanning = signal(false);

  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private initialized = false;
  private loadSeq = 0;

  readonly formatBytes = formatBytes;
  readonly formatClockHm = formatClockHm;
  readonly journeyAnomalyBadges = journeyAnomalyBadges;
  readonly formatTime = formatTime;
  readonly formatDistance = formatDistance;
  readonly formatSpeed = formatSpeed;
  readonly formatDurationShort = formatDurationShort;
  readonly formatRelativeTime = formatRelativeTime;

  readonly activeProgress = computed<ItemProgressPayload | null>(() => {
    const f = this.ws.syncStatus().active_file;
    return f ? (this.ws.itemProgress()[f] ?? null) : null;
  });

  readonly storageOverThreshold = computed(() => isStorageOverThreshold(this.data()?.storage));

  readonly attentionItems = computed<string[]>(() =>
    buildAttentionItems(this.ws.syncError(), this.data()),
  );

  constructor() {
    effect(() => {
      const av = this.ws.archiveVersion();
      const qv = this.ws.queueVersion();
      const ev = this.ws.exportVersion();
      if (!this.initialized || (av === 0 && qv === 0 && ev === 0)) return;
      this.scheduleRefresh();
    });
  }

  async ngOnInit(): Promise<void> {
    void this.vehiclesStore.load();
    await this.loadDashboard(false);
    this.initialized = true;
  }

  ngOnDestroy(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.loadDashboard(true);
    }, 750);
  }

  async selectVehicle(cameraId: number | null): Promise<void> {
    this.selectedVehicleId.set(cameraId);
    await this.loadDashboard(false);
  }

  async loadDashboard(silent: boolean): Promise<void> {
    const seq = ++this.loadSeq;
    if (!silent) {
      this.loading.set(true);
      this.error.set(null);
    }
    try {
      const params: Record<string, string> = {};
      const cid = this.selectedVehicleId();
      if (cid) params['camera_id'] = String(cid);
      const res = await firstValueFrom(this.http.get<DashboardDto>('/api/dashboard', { params }));
      if (seq !== this.loadSeq) return;
      this.data.set(res);
      void this.resolveLabelsBackground(res, seq);
    } catch (err: unknown) {
      if (!silent && seq === this.loadSeq) {
        this.error.set(apiErrorMsg(err, 'Failed to load dashboard summary'));
      }
    } finally {
      if (!silent && seq === this.loadSeq) {
        this.loading.set(false);
      }
    }
  }

  private async resolveLabelsBackground(snapshot: DashboardDto, seq: number): Promise<void> {
    if (snapshot.recent_journeys.length === 0) return;
    const { changed, items } = await resolveMissingJourneyLabels(this.http, snapshot.recent_journeys, 5);
    if (!changed || seq !== this.loadSeq) return;
    this.data.update((cur) => (cur ? applyResolvedJourneyLabels(cur, items) : cur));
  }

  openJourney(day: string, journeyIndex: number): void {
    void this.router.navigate(['/journeys'], { queryParams: { day, journey: journeyIndex } });
  }

  badgeFor(item: DashboardIncidentItemDto) {
    return incidentBadge(item);
  }

  presetLabel(preset: string): string {
    return getExportPresetSpec(preset).label;
  }

  exportState(job: ExportJobDto): ExportJobDto['state'] {
    const live = this.ws.exportProgress()[job.id];
    return (live?.state as ExportJobDto['state']) || job.state;
  }

  exportSeverity(job: ExportJobDto) {
    return exportStateSeverity(this.exportState(job));
  }

  exportPct(job: ExportJobDto): number {
    const live = this.ws.exportProgress()[job.id];
    const p = live ? live.progress : job.progress;
    return Math.round(Math.max(0, Math.min(1, p)) * 100);
  }

  async retryFailed(): Promise<void> {
    this.retrying.set(true);
    try {
      const res = await firstValueFrom(this.http.post<{ updated: number }>('/api/queue/retry', {}));
      this.notice.set(`Re-queued ${res.updated} failed download(s).`);
      await this.loadDashboard(true);
    } catch (err: unknown) {
      this.error.set(apiErrorMsg(err, 'Failed to retry downloads'));
    } finally {
      this.retrying.set(false);
    }
  }

  async prioritizeRecent(): Promise<void> {
    this.prioritizing.set(true);
    try {
      const res = await firstValueFrom(
        this.http.post<{ updated: number }>('/api/queue/prioritize-recent', { hours: 2 }),
      );
      this.notice.set(`Prioritized ${res.updated} clip(s) from the last 2 hours.`);
      await this.loadDashboard(true);
    } catch (err: unknown) {
      this.error.set(apiErrorMsg(err, 'Failed to prioritize recent clips'));
    } finally {
      this.prioritizing.set(false);
    }
  }

  async activateVehicle(id: number): Promise<void> {
    try {
      await this.vehiclesStore.activate(id);
      this.notice.set('Switched active vehicle profile.');
      await this.loadDashboard(true);
    } catch (err: unknown) {
      this.error.set(apiErrorMsg(err, 'Failed to switch active vehicle'));
    }
  }

  async rescanArchive(): Promise<void> {
    this.rescanning.set(true);
    try {
      await firstValueFrom(this.http.post('/api/archive/rescan', {}));
      this.notice.set('Archive rescan complete.');
      await this.loadDashboard(true);
    } catch (err: unknown) {
      this.error.set(apiErrorMsg(err, 'Archive rescan failed'));
    } finally {
      this.rescanning.set(false);
    }
  }
}
