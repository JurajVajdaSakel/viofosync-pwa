import { ScrollingModule } from '@angular/cdk/scrolling';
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
import { firstValueFrom } from 'rxjs';
import type {
  CameraPowerOffResultDto,
  ItemProgressPayload,
  QueueDaySummaryDto,
  QueueDeleteCameraResultDto,
  QueueItemDto,
  QueueSortMode,
  QueueStateFilter,
  QueueSummaryDto,
} from '@viofosync/shared';
import { apiErrorMsg } from '../../core/format';
import { VehiclesStore } from '../../core/vehicles.store';
import { WsProgressService } from '../../core/ws-progress.service';
import {
  VsButtonComponent,
  VsIconComponent,
  VsMessageComponent,
  VsTooltipDirective,
  type VsMessageSeverity,
} from '../../shared/ui';
import { QueueActiveCardComponent } from './queue-active-card.component';
import { QueueBulkBarComponent } from './queue-bulk-bar.component';
import { QueueDaySidebarComponent } from './queue-day-sidebar.component';
import {
  QueueDeleteCameraDialogComponent,
  type QueueDeleteCameraConfirmEvent,
} from './queue-delete-camera-dialog.component';
import {
  analyzeCameraDeleteSelection,
  countForTab,
  dayKeyOfFilename,
  estimateBacklogEta,
  formatCameraDeleteResult,
  mergeUniqueQueueItems,
  selectionBytes,
  type QueueRowActionId,
} from './queue-helpers';
import { QueueImportPanelComponent } from './queue-import-panel.component';
import { QueueItemRowComponent } from './queue-item-row.component';
import { QueueKpiStripComponent } from './queue-kpi-strip.component';
import { QueuePreviewDialogComponent } from './queue-preview-dialog.component';
import { QueueToolbarComponent } from './queue-toolbar.component';

const PAGE_SIZE = 250;
const MAX_PRESERVED_PAGES = 5;

@Component({
  selector: 'vs-queue',
  imports: [
    ScrollingModule,
    VsButtonComponent,
    VsIconComponent,
    VsMessageComponent,
    VsTooltipDirective,
    QueueKpiStripComponent,
    QueueActiveCardComponent,
    QueueToolbarComponent,
    QueueBulkBarComponent,
    QueueDaySidebarComponent,
    QueueDeleteCameraDialogComponent,
    QueueItemRowComponent,
    QueuePreviewDialogComponent,
    QueueImportPanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-7xl mx-auto flex flex-col gap-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-xl font-semibold">Downloads Queue &amp; Import</h1>
          <p class="text-xs text-[var(--vs-muted)]">Active transfers, failed retries, pending backlog, and manual clip upload</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <vs-button
            [label]="retryHeaderLabel()"
            icon="refresh"
            size="sm"
            [severity]="failedCount() > 0 ? 'danger' : 'secondary'"
            [disabled]="failedCount() === 0"
            tooltip="Re-queue all failed downloads"
            (clicked)="retryFailed()"
          />
          <vs-button
            label="Prioritize 2h"
            icon="bolt"
            size="sm"
            severity="secondary"
            tooltip="Move recordings from the last 2 hours to the front of the queue"
            (clicked)="prioritizeRecent(2)"
          />
          <vs-button
            label="Turn Off Camera"
            icon="power"
            size="sm"
            severity="secondary"
            [loading]="poweringOff()"
            [disabled]="cameraOffline()"
            tooltip="Stop recording, turn off Wi-Fi, and arm ~10 min auto power-off"
            (clicked)="powerOffCamera()"
          />
        </div>
      </div>

      <vs-queue-kpi-strip
        [sync]="ws.syncStatus()"
        [summary]="summary()"
        [activeTab]="activeTab()"
        [activeSpeedBps]="activeSpeedBps()"
        [backlogEta]="backlogEta()"
        [pendingTotalCount]="pendingTotalCount()"
        [pendingTotalBytes]="pendingTotalBytes()"
        (selectTab)="setTab($event)"
      />

      <vs-queue-active-card
        [sync]="ws.syncStatus()"
        [activeItem]="summary()?.active_item ?? null"
        [progress]="activeProgress()"
        [wsConnected]="ws.connected()"
        (preview)="openPreview($event)"
        (jumpToDay)="jumpToActiveDay($event)"
      />

      @if (notice(); as n) {
        <vs-message [severity]="n.severity">{{ n.text }}</vs-message>
      }

      <vs-queue-toolbar
        [summary]="summary()"
        [activeTab]="activeTab()"
        [search]="search()"
        [vehicles]="vehiclesStore.vehicles()"
        [selectedVehicleId]="selectedVehicleId()"
        [showDriving]="showDriving()"
        [showParking]="showParking()"
        [showRo]="showRo()"
        [heldOnly]="heldOnly()"
        [sortMode]="sortMode()"
        (selectTab)="setTab($event)"
        (searchChange)="onSearchChange($event)"
        (clearSearch)="clearSearch()"
        (selectVehicle)="selectVehicle($event)"
        (toggleKind)="toggleKind($event)"
        (toggleHeldOnly)="toggleHeldOnly()"
        (sortChange)="setSort($event)"
      >
        @if (selected().size > 0) {
          <vs-queue-bulk-bar
            [selectedCount]="selected().size"
            [selectedBytes]="selectedBytes()"
            [deleting]="deletingCamera()"
            [canDeleteCamera]="canDeleteSelectedFromCamera()"
            [deleteCameraTooltip]="deleteCameraTooltip()"
            (downloadNext)="bulkAction('/api/queue/download-next')"
            (prioritizeTop)="bulkPrioritize('top')"
            (retry)="bulkAction('/api/queue/retry')"
            (skip)="bulkAction('/api/queue/skip')"
            (unskip)="bulkAction('/api/queue/unskip')"
            (lock)="bulkAction('/api/queue/lock')"
            (unlock)="bulkAction('/api/queue/unlock')"
            (deleteCamera)="deleteFromCamera()"
            (clear)="clearSelection()"
          />
        }
      </vs-queue-toolbar>

      <div class="grid lg:grid-cols-12 gap-4">
        <div class="lg:col-span-3">
          <vs-queue-day-sidebar
            [days]="days()"
            [activeDay]="activeDay()"
            [activeTab]="activeTab()"
            [heldOnly]="heldOnly()"
            [totalForTab]="activeListTotal()"
            [activeDownloadDay]="activeDownloadDay()"
            [showEmptyDays]="showEmptyDays()"
            (selectDay)="selectDay($event)"
            (toggleShowEmptyDays)="showEmptyDays.set(!showEmptyDays())"
          />
        </div>

        <section class="lg:col-span-9 vs-card overflow-hidden flex flex-col">
          <div class="px-3 py-2 border-b border-[var(--vs-border)] bg-[var(--vs-surface-alt)]/40 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="flex items-center gap-2.5">
              <label class="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  [checked]="allVisibleSelected()"
                  [disabled]="items().length === 0"
                  (change)="toggleSelectAllVisible($any($event.target).checked)"
                  class="h-4 w-4 accent-[var(--vs-accent)] cursor-pointer"
                />
                <span class="text-[var(--vs-muted)]">Select all visible ({{ items().length }})</span>
              </label>
              @if (activeDay(); as day) {
                <button
                  type="button"
                  (click)="selectDay(null)"
                  class="inline-flex items-center gap-1 rounded-md border border-[var(--vs-border)] bg-[var(--vs-surface)] px-2 py-0.5 font-mono text-[11px] hover:border-[var(--vs-accent)] cursor-pointer"
                  vsTooltip="Show clips from all days"
                >
                  <span>{{ day }}</span>
                  <vs-icon name="close" [size]="11" />
                </button>
              }
            </div>
            <span class="text-[11px] text-[var(--vs-muted)] tabular-nums">{{ showingLabel() }}</span>
          </div>

          @if (items().length === 0) {
            <div class="p-10 text-center flex flex-col items-center gap-3">
              <p class="text-sm text-[var(--vs-muted)]">{{ emptyState().message }}</p>
              @if (emptyState().actionLabel; as label) {
                <vs-button [label]="label" size="sm" severity="secondary" (clicked)="onEmptyAction()" />
              }
            </div>
          } @else {
            <cdk-virtual-scroll-viewport [itemSize]="70" class="h-[520px] w-full">
              <vs-queue-item-row
                *cdkVirtualFor="let item of items(); trackBy: trackById"
                [item]="item"
                [selected]="selected().has(item.filename)"
                [progress]="rowProgress(item)"
                [sortMode]="sortMode()"
                [pendingRank]="pendingRank(item.id)"
                (selectedChange)="toggleSelect(item.filename, $event)"
                (action)="handleRowAction($event, item)"
              />
            </cdk-virtual-scroll-viewport>

            @if (loadMoreLabel(); as label) {
              <div class="px-3 py-2.5 border-t border-[var(--vs-border)] flex items-center justify-center bg-[var(--vs-surface-alt)]/30">
                <vs-button [label]="label" size="sm" severity="secondary" [loading]="loadingMore()" (clicked)="loadMore()" />
              </div>
            }
          }
        </section>
      </div>

      <vs-queue-import-panel />
      <vs-queue-preview-dialog [(visible)]="previewVisible" [(failed)]="previewFailed" [filename]="previewFilename()" />
      <vs-queue-delete-camera-dialog
        [(open)]="deleteDialogOpen"
        [items]="deleteDialogItems()"
        [deleting]="deletingCamera()"
        [cameraOffline]="cameraOffline()"
        (confirmed)="confirmDeleteFromCamera($event)"
      />
    </div>
  `,
})
export class QueueComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  readonly vehiclesStore = inject(VehiclesStore);
  readonly ws = inject(WsProgressService);

  readonly activeTab = signal<QueueStateFilter>('actionable');
  readonly sortMode = signal<QueueSortMode>('order');
  readonly heldOnly = signal(false);
  readonly showEmptyDays = signal(false);
  readonly summary = signal<QueueSummaryDto | null>(null);
  readonly days = signal<QueueDaySummaryDto[]>([]);
  readonly activeDay = signal<string | null>(null);
  readonly items = signal<QueueItemDto[]>([]);
  readonly totalItems = signal(0);
  readonly currentPage = signal(1);
  readonly loadingMore = signal(false);

  readonly search = signal('');
  readonly selectedVehicleId = signal<number | null>(null);
  readonly showDriving = signal(true);
  readonly showParking = signal(true);
  readonly showRo = signal(true);
  readonly selected = signal<Set<string>>(new Set());
  readonly notice = signal<{ severity: VsMessageSeverity; text: string } | null>(null);
  readonly poweringOff = signal(false);
  readonly deletingCamera = signal(false);
  readonly deleteDialogOpen = signal(false);
  readonly deleteDialogItems = signal<readonly QueueItemDto[]>([]);
  readonly previewVisible = signal(false);
  readonly previewFilename = signal<string | null>(null);
  readonly previewFailed = signal(false);

  private deleteDialogIsBulk = false;

  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private loadSeq = 0;
  private lastSeenActiveFile: string | null | undefined = undefined;

  readonly failedCount = computed(() => this.summary()?.failed ?? 0);
  readonly cameraOffline = computed(() => this.ws.syncStatus().dashcam_online === false);
  readonly retryHeaderLabel = computed(() => {
    const f = this.failedCount();
    return f > 0 ? `Retry Failed (${f})` : 'Retry Failed';
  });
  readonly activeTabCount = computed(() => countForTab(this.summary(), this.activeTab()));
  readonly activeListTotal = computed(() =>
    this.heldOnly() ? (this.summary()?.held ?? 0) : this.activeTabCount(),
  );
  readonly pendingTotalCount = computed(() => {
    const s = this.summary();
    return s ? s.pending : this.ws.syncStatus().pending_count;
  });
  readonly pendingTotalBytes = computed(() => this.summary()?.pending_bytes ?? this.ws.syncStatus().pending_bytes);

  private readonly activeFilename = computed(() => {
    const fromSync = this.ws.syncStatus().active_file;
    if (fromSync) return fromSync;
    const item = this.summary()?.active_item;
    if (item?.state === 'downloading' && (this.ws.syncStatus().running || !this.ws.connected())) {
      return item.filename;
    }
    return null;
  });
  readonly activeProgress = computed<ItemProgressPayload | null>(() => {
    const name = this.activeFilename();
    return name ? (this.ws.itemProgress()[name] ?? null) : null;
  });
  readonly activeSpeedBps = computed(() => {
    const bps = this.activeProgress()?.speed_bps ?? 0;
    return bps > 0 ? bps : null;
  });
  readonly backlogEta = computed(() => estimateBacklogEta(this.pendingTotalBytes(), this.activeSpeedBps()));
  readonly activeDownloadDay = computed(() => dayKeyOfFilename(this.activeFilename()));

  readonly hasActiveFilters = computed(() =>
    Boolean(
      this.search().trim() ||
        !this.showDriving() ||
        !this.showParking() ||
        !this.showRo() ||
        this.heldOnly() ||
        this.selectedVehicleId() !== null,
    ),
  );

  readonly showingLabel = computed(() => {
    const total = this.totalItems();
    return `Showing ${this.items().length} of ${total} ${total === 1 ? 'clip' : 'clips'}`;
  });
  readonly loadMoreLabel = computed(() => {
    if (this.activeDay() !== null || this.items().length >= this.totalItems()) return null;
    return `Load more (${this.totalItems() - this.items().length} remaining)`;
  });
  readonly emptyState = computed(() => {
    const day = this.activeDay();
    const listCount = this.activeListTotal();
    if (day && listCount > 0) {
      return { message: `No matching clips on ${day}.`, actionLabel: `Show all days (${listCount})`, mode: 'all-days' as const };
    }
    if (this.activeTab() === 'actionable' && !this.hasActiveFilters()) {
      return { message: 'Queue is clear — no pending or failed clips.', actionLabel: 'View Completed', mode: 'completed' as const };
    }
    return { message: 'No queue items match the current filters.', actionLabel: null, mode: 'none' as const };
  });

  readonly selectedBytes = computed(() => selectionBytes(this.items(), this.selected()));
  readonly selectedDeletePlan = computed(() => {
    const sel = this.selected();
    if (sel.size === 0) return analyzeCameraDeleteSelection([]);
    return analyzeCameraDeleteSelection(this.items().filter((i) => sel.has(i.filename)));
  });
  readonly canDeleteSelectedFromCamera = computed(() => this.selectedDeletePlan().deletableCount > 0);
  readonly deleteCameraTooltip = computed(() => {
    const plan = this.selectedDeletePlan();
    if (plan.deletableCount === 0) {
      return 'Selected clips are already deleted from the camera or were manually imported';
    }
    if (plan.undownloaded > 0 && plan.verified > 0) {
      return `Delete ${plan.deletableCount} clip(s) from the camera SD card (${plan.verified} verified, ${plan.undownloaded} undownloaded)`;
    }
    if (plan.undownloaded > 0) {
      return `Permanently delete ${plan.undownloaded} undownloaded clip(s) from the camera SD card`;
    }
    return `Delete ${plan.verified} verified clip(s) from the camera SD card`;
  });
  readonly allVisibleSelected = computed(() => {
    const list = this.items();
    const sel = this.selected();
    return list.length > 0 && list.every((i) => sel.has(i.filename));
  });

  private readonly pendingRankMap = computed(() => {
    const map = new Map<number, number>();
    let rank = 0;
    for (const item of this.items()) {
      if (item.state === 'pending' && !item.held) {
        rank += 1;
        map.set(item.id, rank);
      }
    }
    return map;
  });

  constructor() {
    effect(() => {
      if (this.ws.queueVersion() > 0) this.scheduleReload(150);
    });
    effect(() => {
      const af = this.ws.syncStatus().active_file;
      if (this.lastSeenActiveFile === undefined) {
        this.lastSeenActiveFile = af;
        return;
      }
      if (af !== this.lastSeenActiveFile) {
        this.lastSeenActiveFile = af;
        if (af !== (this.summary()?.active_item?.filename ?? null)) {
          this.scheduleReload(150);
        }
      }
    });
  }

  async ngOnInit(): Promise<void> {
    void this.vehiclesStore.load();
    await this.reload();
  }

  ngOnDestroy(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    if (this.searchTimer) clearTimeout(this.searchTimer);
  }

  trackById = (_idx: number, item: QueueItemDto) => item.id;
  pendingRank(id: number): number | null {
    return this.pendingRankMap().get(id) ?? null;
  }
  rowProgress(item: QueueItemDto): ItemProgressPayload | null {
    return item.state === 'downloading' ? (this.ws.itemProgress()[item.filename] ?? null) : null;
  }
  clearSelection(): void {
    this.selected.set(new Set());
  }

  openPreview(filename: string): void {
    this.previewFilename.set(filename);
    this.previewFailed.set(false);
    this.previewVisible.set(true);
  }

  onEmptyAction(): void {
    const mode = this.emptyState().mode;
    if (mode === 'all-days') void this.selectDay(null);
    else if (mode === 'completed') void this.setTab('completed');
  }

  private scheduleReload(delayMs: number): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      void this.reload(true);
    }, delayMs);
  }

  private pruneSelection(visibleItems: readonly QueueItemDto[]): void {
    const cur = this.selected();
    if (cur.size === 0) return;
    const valid = new Set(visibleItems.map((i) => i.filename));
    const next = new Set<string>();
    for (const name of cur) {
      if (valid.has(name)) next.add(name);
    }
    if (next.size !== cur.size) this.selected.set(next);
  }

  private baseFilterParams(): Record<string, string> {
    const params: Record<string, string> = {
      driving: String(this.showDriving()),
      parking: String(this.showParking()),
      ro: String(this.showRo()),
    };
    const q = this.search().trim();
    if (q) params['search'] = q;
    const cid = this.selectedVehicleId();
    if (cid) params['camera_id'] = String(cid);
    return params;
  }

  private listQueryParams(page: number): Record<string, string> {
    const params: Record<string, string> = {
      ...this.baseFilterParams(),
      state: this.activeTab(),
      sort: this.sortMode(),
      page: String(page),
      per_page: String(PAGE_SIZE),
    };
    if (this.heldOnly()) params['held_only'] = 'true';
    return params;
  }

  async setTab(tab: QueueStateFilter): Promise<void> {
    if (this.activeTab() === tab) return;
    this.activeTab.set(tab);
    if (tab !== 'actionable' && tab !== 'pending') this.heldOnly.set(false);
    this.clearSelection();
    await this.reload();
  }

  async setSort(sort: QueueSortMode): Promise<void> {
    this.sortMode.set(sort);
    await this.reload();
  }

  onSearchChange(val: string): void {
    this.search.set(val);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.clearSelection();
      void this.reload();
    }, 200);
  }

  async clearSearch(): Promise<void> {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.search.set('');
    this.clearSelection();
    await this.reload();
  }

  async toggleKind(kind: 'driving' | 'parking' | 'ro'): Promise<void> {
    if (kind === 'driving') this.showDriving.set(!this.showDriving());
    else if (kind === 'parking') this.showParking.set(!this.showParking());
    else this.showRo.set(!this.showRo());
    this.clearSelection();
    await this.reload();
  }

  async toggleHeldOnly(): Promise<void> {
    this.heldOnly.set(!this.heldOnly());
    this.clearSelection();
    await this.reload();
  }

  async selectVehicle(cameraId: number | string | null): Promise<void> {
    this.selectedVehicleId.set(cameraId === null || cameraId === '' ? null : Number(cameraId));
    this.clearSelection();
    await this.reload();
  }

  async selectDay(day: string | null): Promise<void> {
    this.activeDay.set(day);
    this.clearSelection();
    await this.reload();
  }

  async jumpToActiveDay(day: string): Promise<void> {
    const tab = this.activeTab();
    if (tab === 'failed' || tab === 'skipped' || tab === 'completed') {
      this.activeTab.set('actionable');
    }
    this.heldOnly.set(false);
    this.activeDay.set(day);
    this.clearSelection();
    await this.reload();
  }

  private async fetchInitialOrPreserved(day: string | null, pagesToLoad: number) {
    if (day) {
      const res = await firstValueFrom(this.http.get<{ items: QueueItemDto[] }>(`/api/queue/day/${encodeURIComponent(day)}`, { params: this.listQueryParams(1) }));
      return { items: res.items, total: res.items.length, page: 1 };
    }
    const results = await Promise.all(
      Array.from({ length: pagesToLoad }, (_, idx) =>
        firstValueFrom(this.http.get<{ items: QueueItemDto[]; total: number }>('/api/queue', { params: this.listQueryParams(idx + 1) })),
      ),
    );
    return { items: mergeUniqueQueueItems(results.map((r) => r.items)), total: results[0].total, page: pagesToLoad };
  }

  async reload(preservePages = false): Promise<void> {
    const seq = ++this.loadSeq;
    const base = this.baseFilterParams();
    const day = this.activeDay();
    const pagesToLoad = preservePages && day === null ? Math.min(this.currentPage(), MAX_PRESERVED_PAGES) : 1;
    try {
      const [summaryRes, daysRes, listData] = await Promise.all([
        firstValueFrom(this.http.get<QueueSummaryDto>('/api/queue/summary', { params: base })),
        firstValueFrom(this.http.get<{ days: QueueDaySummaryDto[] }>('/api/queue/days', { params: base })),
        this.fetchInitialOrPreserved(day, pagesToLoad),
      ]);
      if (seq !== this.loadSeq) return;
      this.summary.set(summaryRes);
      this.days.set(daysRes.days);
      this.items.set(listData.items);
      this.totalItems.set(listData.total);
      this.currentPage.set(listData.page);
      this.pruneSelection(listData.items);
    } catch {
      // Non-fatal
    }
  }

  async loadMore(): Promise<void> {
    if (this.activeDay() !== null || this.loadingMore()) return;
    const nextPage = this.currentPage() + 1;
    this.loadingMore.set(true);
    try {
      const res = await firstValueFrom(
        this.http.get<{ items: QueueItemDto[]; total: number }>('/api/queue', { params: this.listQueryParams(nextPage) }),
      );
      this.items.set(mergeUniqueQueueItems([this.items(), res.items]));
      this.totalItems.set(res.total);
      this.currentPage.set(nextPage);
    } finally {
      this.loadingMore.set(false);
    }
  }

  toggleSelect(filename: string, checked: boolean): void {
    this.selected.update((prev) => {
      const next = new Set(prev);
      if (checked) next.add(filename);
      else next.delete(filename);
      return next;
    });
  }

  toggleSelectAllVisible(checked: boolean): void {
    this.selected.set(checked ? new Set(this.items().map((i) => i.filename)) : new Set());
  }

  handleRowAction(action: QueueRowActionId, item: QueueItemDto): void {
    if (action === 'preview') {
      this.openPreview(item.filename);
      return;
    }
    if (action === 'delete') {
      this.openDeleteDialog([item], false);
      return;
    }
    const urlMap: Record<Exclude<QueueRowActionId, 'preview' | 'delete'>, string> = {
      'download-next': '/api/queue/download-next',
      retry: '/api/queue/retry',
      skip: '/api/queue/skip',
      unskip: '/api/queue/unskip',
      lock: item.locked ? '/api/queue/unlock' : '/api/queue/lock',
    };
    void this.singleAction(urlMap[action], item.filename);
  }

  private async singleAction(url: string, filename: string): Promise<void> {
    try {
      await firstValueFrom(this.http.post(url, { filenames: [filename] }));
      await this.reload(true);
    } catch (err: unknown) {
      this.notice.set({ severity: 'error', text: apiErrorMsg(err, 'Queue action failed') });
    }
  }

  async bulkAction(url: string): Promise<void> {
    const filenames = [...this.selected()];
    if (filenames.length === 0) return;
    try {
      const res = await firstValueFrom(this.http.post<{ updated?: number }>(url, { filenames }));
      this.notice.set({ severity: 'info', text: `Updated ${res.updated ?? filenames.length} clip(s).` });
      this.clearSelection();
      await this.reload(true);
    } catch (err: unknown) {
      this.notice.set({ severity: 'error', text: apiErrorMsg(err, 'Bulk action failed') });
    }
  }

  async bulkPrioritize(position: 'top' | 'bottom'): Promise<void> {
    const filenames = [...this.selected()];
    if (filenames.length === 0) return;
    try {
      await firstValueFrom(this.http.post('/api/queue/prioritize', { filenames, position }));
      this.clearSelection();
      await this.reload(true);
    } catch (err: unknown) {
      this.notice.set({ severity: 'error', text: apiErrorMsg(err, 'Prioritize failed') });
    }
  }

  async retryFailed(): Promise<void> {
    try {
      const res = await firstValueFrom(this.http.post<{ updated: number }>('/api/queue/retry', {}));
      this.notice.set({ severity: 'info', text: `Re-queued ${res.updated} failed clip(s).` });
      await this.reload(true);
    } catch (err: unknown) {
      this.notice.set({ severity: 'error', text: apiErrorMsg(err, 'Retry failed') });
    }
  }

  async prioritizeRecent(hours: number): Promise<void> {
    try {
      const res = await firstValueFrom(this.http.post<{ updated: number }>('/api/queue/prioritize-recent', { hours }));
      this.notice.set({ severity: 'info', text: `Prioritized ${res.updated} clip(s) from last ${hours}h.` });
      await this.reload(true);
    } catch (err: unknown) {
      this.notice.set({ severity: 'error', text: apiErrorMsg(err, 'Prioritize recent failed') });
    }
  }

  async powerOffCamera(): Promise<void> {
    const active = this.ws.syncStatus().active_file;
    const extra = active ? ` Note: ${active} is currently downloading and will be interrupted.` : '';
    if (!window.confirm(`Turn off the dashcam? This stops recording, disables Wi-Fi, and arms ~10 min auto power-off.${extra}`)) {
      return;
    }
    this.poweringOff.set(true);
    try {
      const res = await firstValueFrom(this.http.post<CameraPowerOffResultDto>('/api/camera/power-off', {}));
      this.notice.set({ severity: res.ok ? 'info' : 'warn', text: res.message });
    } catch (err: unknown) {
      this.notice.set({ severity: 'error', text: apiErrorMsg(err, 'Camera power-off failed') });
    } finally {
      this.poweringOff.set(false);
    }
  }

  private openDeleteDialog(items: readonly QueueItemDto[], isBulk: boolean): void {
    if (items.length === 0) return;
    this.deleteDialogIsBulk = isBulk;
    this.deleteDialogItems.set([...items]);
    this.deleteDialogOpen.set(true);
  }

  deleteFromCamera(): void {
    const sel = this.selected();
    if (sel.size === 0) return;
    const selectedItems = this.items().filter((i) => sel.has(i.filename));
    this.openDeleteDialog(selectedItems, true);
  }

  async confirmDeleteFromCamera(ev: QueueDeleteCameraConfirmEvent): Promise<void> {
    this.deletingCamera.set(true);
    try {
      const res = await firstValueFrom(
        this.http.post<QueueDeleteCameraResultDto>('/api/queue/delete-camera', {
          filenames: ev.filenames,
          allow_unverified: ev.allowUnverified,
          force: ev.force,
        }),
      );
      this.notice.set(formatCameraDeleteResult(res));
      if (this.deleteDialogIsBulk) this.clearSelection();
      this.deleteDialogOpen.set(false);
      await this.reload(true);
    } catch (err: unknown) {
      this.notice.set({ severity: 'error', text: apiErrorMsg(err, 'Delete from camera failed') });
      this.deleteDialogOpen.set(false);
    } finally {
      this.deletingCamera.set(false);
    }
  }
}
