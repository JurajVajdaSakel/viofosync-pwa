import { ScrollingModule } from '@angular/cdk/scrolling';
import { HttpClient, HttpEventType } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import type { QueueDaySummaryDto, QueueItemDto } from '@viofosync/shared';
import { apiErrorMsg, formatBytes, formatTime } from '../../core/format';
import { VehiclesStore } from '../../core/vehicles.store';
import { WsProgressService } from '../../core/ws-progress.service';
import { VsButtonComponent, VsIconComponent, VsMessageComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';

function formatEta(etaS: number | null | undefined): string {
  if (etaS === null || etaS === undefined || !Number.isFinite(etaS) || etaS < 0) return '';
  if (etaS >= 60) return `${Math.floor(etaS / 60)}m ${Math.round(etaS % 60)}s`;
  return `${Math.round(etaS)}s`;
}

@Component({
  selector: 'vs-queue',
  imports: [ScrollingModule, FormsModule, VsButtonComponent, VsIconComponent, VsMessageComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-7xl mx-auto flex flex-col gap-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-xl font-semibold">Downloads Queue &amp; Import</h1>
          <p class="text-xs text-[var(--vs-muted)]">Virtualized dashcam backlog, bulk actions, and manual clip upload</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <vs-button label="Retry Failed" icon="refresh" size="sm" severity="secondary" tooltip="Re-queue all failed downloads" (clicked)="retryFailed()" />
          <vs-button label="Prioritize 2h" icon="bolt" size="sm" severity="secondary" tooltip="Move recordings from the last 2 hours to the front of the queue" (clicked)="prioritizeRecent(2)" />
        </div>
      </div>

      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="vs-card p-3">
          <div class="text-xs text-[var(--vs-muted)]">Pending Clips</div>
          <div class="text-xl font-semibold mt-0.5">{{ ws.syncStatus().pending_count }}</div>
        </div>
        <div class="vs-card p-3">
          <div class="text-xs text-[var(--vs-muted)]">Pending Volume</div>
          <div class="text-xl font-semibold mt-0.5">{{ formatBytes(ws.syncStatus().pending_bytes) }}</div>
        </div>
        <div class="vs-card p-3">
          <div class="text-xs text-[var(--vs-muted)]">Active Link</div>
          <div class="text-xl font-semibold mt-0.5 capitalize">{{ ws.syncStatus().source ?? 'none' }}</div>
        </div>
        <div class="vs-card p-3">
          <div class="text-xs text-[var(--vs-muted)]">Selected</div>
          <div class="text-xl font-semibold mt-0.5">{{ selected().size }}</div>
        </div>
      </div>

      @if (notice()) {
        <vs-message severity="info">{{ notice() }}</vs-message>
      }

      <div class="vs-card p-3 flex flex-wrap items-center gap-2">
        <input
          type="text"
          [ngModel]="search()"
          (ngModelChange)="search.set($event); reload()"
          placeholder="Search filename..."
          class="vs-input w-56"
          vsTooltip="Filter queue entries by filename"
        />
        @if (vehiclesStore.vehicles().length > 1) {
          <select
            [ngModel]="selectedVehicleId()"
            (ngModelChange)="selectVehicle($event)"
            class="vs-select max-w-[160px]"
            vsTooltip="Filter queue by vehicle"
            aria-label="Filter queue by vehicle"
          >
            <option [ngValue]="null">All vehicles</option>
            @for (v of vehiclesStore.vehicles(); track v.id) {
              <option [ngValue]="v.id">{{ v.name }}</option>
            }
          </select>
        }
        <vs-button label="Driving" size="xs" [severity]="showDriving() ? 'primary' : 'secondary'" tooltip="Show normal driving clips" (clicked)="showDriving.set(!showDriving()); reload()" />
        <vs-button label="Parking" size="xs" [severity]="showParking() ? 'primary' : 'secondary'" tooltip="Show parking mode clips" (clicked)="showParking.set(!showParking()); reload()" />
        <vs-button label="RO" size="xs" [severity]="showRo() ? 'primary' : 'secondary'" tooltip="Show locked read-only event clips" (clicked)="showRo.set(!showRo()); reload()" />

        @if (selected().size > 0) {
          <div class="flex flex-wrap items-center gap-1.5 ml-auto">
            <vs-button label="Download Next" size="xs" icon="arrow-up" tooltip="Force download selected clips next regardless of scope" (clicked)="bulkAction('/api/queue/download-next')" />
            <vs-button label="Top" size="xs" severity="secondary" tooltip="Move selected clips to top of queue" (clicked)="bulkPrioritize('top')" />
            <vs-button label="Skip" size="xs" severity="secondary" tooltip="Skip downloading selected clips" (clicked)="bulkAction('/api/queue/skip')" />
            <vs-button label="Unskip" size="xs" severity="secondary" tooltip="Re-enable skipped clips" (clicked)="bulkAction('/api/queue/unskip')" />
            <vs-button label="Lock" size="xs" severity="secondary" tooltip="Protect selected clips from retention eviction" (clicked)="bulkAction('/api/queue/lock')" />
            <vs-button label="Delete Camera" size="xs" severity="danger" icon="trash" tooltip="Delete verified clips from the camera SD card" (clicked)="deleteFromCamera()" />
          </div>
        }
      </div>

      <div class="grid lg:grid-cols-12 gap-4">
        <div class="lg:col-span-3 vs-card p-2 flex lg:flex-col gap-1 overflow-x-auto lg:overflow-y-auto lg:max-h-[540px]">
          <button
            type="button"
            (click)="selectDay(null)"
            class="text-left px-3 py-2 rounded-lg text-sm cursor-pointer shrink-0"
            [class]="activeDay() === null ? 'bg-[var(--vs-surface-alt)] text-[var(--vs-accent)] font-medium' : 'hover:bg-[var(--vs-surface-alt)]'"
          >
            All Days
          </button>
          @for (d of days(); track d.day) {
            <button
              type="button"
              (click)="selectDay(d.day)"
              class="text-left px-3 py-2 rounded-lg text-sm cursor-pointer shrink-0 flex items-center justify-between gap-2"
              [class]="activeDay() === d.day ? 'bg-[var(--vs-surface-alt)] text-[var(--vs-accent)] font-medium' : 'hover:bg-[var(--vs-surface-alt)]'"
            >
              <span>{{ d.day }}</span>
              <span class="text-xs text-[var(--vs-muted)]">{{ d.pending }}/{{ d.total }}</span>
            </button>
          }
        </div>

        <div class="lg:col-span-9 vs-card overflow-hidden">
          @if (items().length === 0) {
            <div class="p-8 text-center text-sm text-[var(--vs-muted)]">No queue items match the current filters.</div>
          } @else {
            <cdk-virtual-scroll-viewport [itemSize]="58" class="h-[520px] w-full">
              <div
                *cdkVirtualFor="let item of items(); trackBy: trackById"
                class="h-[58px] px-3 border-b border-[var(--vs-border)] flex items-center gap-3 text-sm"
              >
                <input
                  type="checkbox"
                  [checked]="selected().has(item.filename)"
                  (change)="toggleSelect(item.filename, $any($event.target).checked)"
                  [attr.aria-label]="'Select ' + item.filename"
                  class="h-4 w-4 accent-[var(--vs-accent)] cursor-pointer shrink-0"
                />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2">
                    <span class="font-mono text-xs truncate">{{ item.filename }}</span>
                    @if (item.is_ro) {
                      <vs-tag severity="danger" value="RO" />
                    }
                    @if (item.event_type === 'parking') {
                      <vs-tag severity="info" value="P" />
                    }
                    @if (item.locked) {
                      <vs-icon name="lock" [size]="12" class="text-[var(--vs-warn)]" vsTooltip="Locked against auto-eviction" />
                    }
                    @if (item.held) {
                      <vs-tag severity="warn" [value]="item.stranded ? 'Stranded' : 'Held'" />
                    }
                  </div>
                  <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--vs-muted)] mt-0.5">
                    <span>{{ formatBytes(item.remote_size) }}</span>
                    <span>{{ formatTime(item.recorded_at) }}</span>
                    @if (itemProgressInfo(item.filename); as info) {
                      <div class="flex items-center gap-1.5">
                        <div class="w-24 h-1.5 rounded-full bg-[var(--vs-surface-alt)] overflow-hidden">
                          <div class="h-full bg-[var(--vs-accent)]" [style.width.%]="info.pct"></div>
                        </div>
                        <span>{{ info.pct }}%</span>
                        @if (info.speedLabel) {
                          <span class="font-mono">{{ info.speedLabel }}</span>
                        }
                        @if (info.etaLabel) {
                          <span class="font-mono">ETA {{ info.etaLabel }}</span>
                        }
                      </div>
                    }
                  </div>
                </div>
                <vs-tag [severity]="stateSeverity(item.state)" [value]="item.state" />
              </div>
            </cdk-virtual-scroll-viewport>
          }
        </div>
      </div>

      <div
        class="vs-card p-4 flex flex-col gap-3 border-2 transition-colors"
        [class]="dragOver() ? 'border-[var(--vs-accent)] bg-[var(--vs-surface-alt)]/50' : 'border-transparent'"
        (dragover)="onDragOver($event)"
        (dragleave)="dragOver.set(false)"
        (drop)="onDrop($event)"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="text-sm font-semibold">Manual Import</h2>
          <span class="text-[11px] text-[var(--vs-muted)]">Drag and drop .MP4 clips here or pick files</span>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <input type="text" [(ngModel)]="importPath" placeholder="/recordings/import (optional override)" class="vs-input flex-1 min-w-56" vsTooltip="Folder path inside the container to scan for MP4 files" />
          <vs-button label="Scan Folder" icon="search" size="sm" severity="secondary" tooltip="Preview MP4 clips found in the import folder" (clicked)="scanFolder()" />
          <vs-button label="Ingest Folder" icon="folder-open" size="sm" tooltip="Copy recognized clips from the import folder into the archive" (clicked)="ingestFolder()" />
          <label
            vsTooltip="Upload MP4 clips directly from your browser"
            class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--vs-border)] text-xs cursor-pointer hover:bg-[var(--vs-surface-alt)]"
          >
            <vs-icon name="upload" [size]="13" />
            <span>Upload MP4s</span>
            <input type="file" accept=".mp4,.MP4" multiple class="sr-only" (change)="uploadFiles($event)" />
          </label>
        </div>
        @if (uploadProgress(); as up) {
          <div class="flex flex-col gap-1 text-xs">
            <div class="flex items-center justify-between text-[var(--vs-muted)]">
              <span class="truncate font-mono">Uploading {{ up.index }}/{{ up.total }}: {{ up.filename }}</span>
              <span class="font-mono shrink-0 ml-2">{{ up.pct }}%</span>
            </div>
            <div class="h-1.5 w-full rounded-full bg-[var(--vs-surface-alt)] overflow-hidden">
              <div class="h-full bg-[var(--vs-accent)] transition-all" [style.width.%]="up.pct"></div>
            </div>
          </div>
        }
        @if (importStatus()) {
          <div class="text-xs text-[var(--vs-muted)]">{{ importStatus() }}</div>
        }
      </div>
    </div>
  `,
})
export class QueueComponent implements OnInit {
  private readonly http = inject(HttpClient);
  readonly vehiclesStore = inject(VehiclesStore);
  readonly ws = inject(WsProgressService);

  readonly days = signal<QueueDaySummaryDto[]>([]);
  readonly activeDay = signal<string | null>(null);
  readonly items = signal<QueueItemDto[]>([]);
  readonly search = signal('');
  readonly selectedVehicleId = signal<number | null>(null);
  readonly showDriving = signal(true);
  readonly showParking = signal(true);
  readonly showRo = signal(true);
  readonly selected = signal<Set<string>>(new Set());
  readonly notice = signal<string | null>(null);
  readonly importStatus = signal<string | null>(null);
  readonly dragOver = signal(false);
  readonly uploadProgress = signal<{ filename: string; pct: number; index: number; total: number } | null>(null);

  importPath = '';
  readonly formatBytes = formatBytes;
  readonly formatTime = formatTime;

  private readonly lastQueueVer = computed(() => this.ws.queueVersion());

  constructor() {
    effect(() => {
      const v = this.lastQueueVer();
      if (v > 0) void this.reload();
    });
  }

  async ngOnInit(): Promise<void> {
    void this.vehiclesStore.load();
    await this.reload();
  }

  trackById = (_idx: number, item: QueueItemDto) => item.id;

  itemProgressInfo(filename: string): { pct: number; speedLabel: string; etaLabel: string } | null {
    const p = this.ws.itemProgress()[filename];
    if (!p || !p.total_bytes) return null;
    const pct = Math.min(100, Math.round((p.bytes_done / p.total_bytes) * 100));
    const speedLabel = p.speed_bps > 0 ? `${formatBytes(p.speed_bps)}/s` : '';
    const etaLabel = formatEta(p.eta_s);
    return { pct, speedLabel, etaLabel };
  }

  stateSeverity(state: string): 'success' | 'info' | 'warn' | 'danger' | 'secondary' {
    switch (state) {
      case 'done':
        return 'success';
      case 'downloading':
        return 'info';
      case 'failed':
        return 'danger';
      case 'skipped':
      case 'gone':
        return 'secondary';
      default:
        return 'warn';
    }
  }

  async selectVehicle(cameraId: number | string | null): Promise<void> {
    this.selectedVehicleId.set(cameraId === null || cameraId === '' ? null : Number(cameraId));
    await this.reload();
  }

  async selectDay(day: string | null): Promise<void> {
    this.activeDay.set(day);
    await this.reload();
  }

  async reload(): Promise<void> {
    const params: Record<string, string> = {
      driving: String(this.showDriving()),
      parking: String(this.showParking()),
      ro: String(this.showRo()),
    };
    if (this.search().trim()) params['search'] = this.search().trim();
    const cid = this.selectedVehicleId();
    if (cid) params['camera_id'] = String(cid);

    try {
      const daysRes = await firstValueFrom(
        this.http.get<{ days: QueueDaySummaryDto[] }>('/api/queue/days', { params }),
      );
      this.days.set(daysRes.days);

      const day = this.activeDay();
      if (day) {
        const res = await firstValueFrom(
          this.http.get<{ items: QueueItemDto[] }>(`/api/queue/day/${encodeURIComponent(day)}`, { params }),
        );
        this.items.set(res.items);
      } else {
        const res = await firstValueFrom(
          this.http.get<{ items: QueueItemDto[] }>('/api/queue', {
            params: { per_page: '500', ...params },
          }),
        );
        this.items.set(res.items);
      }
    } catch {
      // Non-fatal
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

  async bulkAction(url: string): Promise<void> {
    const filenames = [...this.selected()];
    if (filenames.length === 0) return;
    await firstValueFrom(this.http.post(url, { filenames }));
    this.notice.set(`Updated ${filenames.length} clip(s).`);
    this.selected.set(new Set());
    await this.reload();
  }

  async bulkPrioritize(position: 'top' | 'bottom'): Promise<void> {
    const filenames = [...this.selected()];
    if (filenames.length === 0) return;
    await firstValueFrom(this.http.post('/api/queue/prioritize', { filenames, position }));
    this.selected.set(new Set());
    await this.reload();
  }

  async retryFailed(): Promise<void> {
    const res = await firstValueFrom(this.http.post<{ updated: number }>('/api/queue/retry', {}));
    this.notice.set(`Re-queued ${res.updated} failed clip(s).`);
    await this.reload();
  }

  async prioritizeRecent(hours: number): Promise<void> {
    const res = await firstValueFrom(
      this.http.post<{ updated: number }>('/api/queue/prioritize-recent', { hours }),
    );
    this.notice.set(`Prioritized ${res.updated} clip(s) from last ${hours}h.`);
    await this.reload();
  }

  async deleteFromCamera(): Promise<void> {
    const filenames = [...this.selected()];
    if (filenames.length === 0) return;
    if (!window.confirm(`Delete ${filenames.length} verified clip(s) from the dashcam SD card?`)) return;
    const res = await firstValueFrom(
      this.http.post<{ deleted: number; refused: Array<{ filename: string; reason: string }> }>(
        '/api/queue/delete-camera',
        { filenames },
      ),
    );
    this.notice.set(`Deleted ${res.deleted}; refused ${res.refused.length}.`);
    this.selected.set(new Set());
    await this.reload();
  }

  async scanFolder(): Promise<void> {
    try {
      const res = await firstValueFrom(
        this.http.post<{ recognised: unknown[]; present_count: number; skipped_count: number }>(
          '/api/import/scan',
          { path: this.importPath || undefined },
        ),
      );
      this.importStatus.set(
        `Found ${res.recognised.length} clips (${res.present_count} already archived, ${res.skipped_count} ignored).`,
      );
    } catch (err: unknown) {
      this.importStatus.set(apiErrorMsg(err, 'Scan failed'));
    }
  }

  async ingestFolder(): Promise<void> {
    try {
      await firstValueFrom(this.http.post('/api/import/ingest', { path: this.importPath || undefined }));
      this.importStatus.set('Folder ingest started in background.');
    } catch (err: unknown) {
      this.importStatus.set(apiErrorMsg(err, 'Ingest failed'));
    }
  }

  onDragOver(ev: DragEvent): void {
    ev.preventDefault();
    this.dragOver.set(true);
  }

  onDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.dragOver.set(false);
    const files = [...(ev.dataTransfer?.files ?? [])].filter((f) => f.name.toLowerCase().endsWith('.mp4'));
    if (files.length > 0) void this.uploadBatch(files);
  }

  uploadFiles(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    const files = input.files ? [...input.files] : [];
    input.value = '';
    if (files.length > 0) void this.uploadBatch(files);
  }

  private uploadOneFile(f: File, index: number, total: number): Promise<string> {
    return new Promise((resolve, reject) => {
      this.http
        .post<{ status: string }>('/api/import/upload', f, {
          observe: 'events',
          reportProgress: true,
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Import-Path': f.name,
            'X-Import-Size': String(f.size),
          },
        })
        .subscribe({
          next: (event) => {
            if (event.type === HttpEventType.UploadProgress) {
              const denom = event.total || f.size || 1;
              this.uploadProgress.set({ filename: f.name, pct: Math.min(100, Math.round((event.loaded / denom) * 100)), index, total });
            } else if (event.type === HttpEventType.Response) {
              resolve(event.body?.status ?? 'error');
            }
          },
          error: reject,
        });
    });
  }

  private async uploadBatch(files: readonly File[]): Promise<void> {
    let imported = 0;
    try {
      for (let i = 0; i < files.length; i++) {
        this.uploadProgress.set({ filename: files[i].name, pct: 0, index: i + 1, total: files.length });
        try {
          const status = await this.uploadOneFile(files[i], i + 1, files.length);
          if (status === 'imported') imported += 1;
        } catch {
          // Continue batch
        }
      }
      this.importStatus.set(`Uploaded ${files.length} file(s); ${imported} newly imported.`);
    } finally {
      this.uploadProgress.set(null);
    }
  }
}
