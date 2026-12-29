import { ScrollingModule } from '@angular/cdk/scrolling';
import { HttpClient } from '@angular/common/http';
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
import { ButtonModule } from 'primeng/button';
import { CheckboxModule } from 'primeng/checkbox';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { TagModule } from 'primeng/tag';
import type { QueueDaySummaryDto, QueueItemDto } from '@viofosync/shared';
import { formatBytes, formatTime } from '../../core/format';
import { WsProgressService } from '../../core/ws-progress.service';

@Component({
  selector: 'vs-queue',
  imports: [ScrollingModule, FormsModule, ButtonModule, CheckboxModule, InputTextModule, MessageModule, TagModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-7xl mx-auto flex flex-col gap-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-xl font-semibold">Downloads Queue &amp; Import</h1>
          <p class="text-xs text-[var(--vs-muted)]">Virtualized dashcam backlog, bulk actions, and manual clip upload</p>
        </div>
        <div class="flex items-center gap-2">
          <p-button label="Retry Failed" icon="pi pi-refresh" size="small" severity="secondary" (onClick)="retryFailed()" />
          <p-button label="Prioritize 2h" icon="pi pi-bolt" size="small" severity="secondary" (onClick)="prioritizeRecent(2)" />
        </div>
      </div>

      <!-- KPI strip -->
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
        <p-message severity="info">{{ notice() }}</p-message>
      }

      <!-- Filter & bulk actions bar -->
      <div class="vs-card p-3 flex flex-wrap items-center gap-2">
        <input
          pInputText
          [ngModel]="search()"
          (ngModelChange)="search.set($event); reload()"
          placeholder="Search filename..."
          class="w-56"
        />
        <p-button label="Driving" size="small" [severity]="showDriving() ? 'primary' : 'secondary'" (onClick)="showDriving.set(!showDriving()); reload()" />
        <p-button label="Parking" size="small" [severity]="showParking() ? 'primary' : 'secondary'" (onClick)="showParking.set(!showParking()); reload()" />
        <p-button label="RO" size="small" [severity]="showRo() ? 'primary' : 'secondary'" (onClick)="showRo.set(!showRo()); reload()" />

        @if (selected().size > 0) {
          <div class="flex flex-wrap items-center gap-1.5 ml-auto">
            <p-button label="Download Next" size="small" icon="pi pi-arrow-up" (onClick)="bulkAction('/api/queue/download-next')" />
            <p-button label="Top" size="small" severity="secondary" (onClick)="bulkPrioritize('top')" />
            <p-button label="Skip" size="small" severity="secondary" (onClick)="bulkAction('/api/queue/skip')" />
            <p-button label="Unskip" size="small" severity="secondary" (onClick)="bulkAction('/api/queue/unskip')" />
            <p-button label="Lock" size="small" severity="secondary" (onClick)="bulkAction('/api/queue/lock')" />
            <p-button label="Delete Camera" size="small" severity="danger" icon="pi pi-trash" (onClick)="deleteFromCamera()" />
          </div>
        }
      </div>

      <div class="grid lg:grid-cols-12 gap-4">
        <!-- Day picker -->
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

        <!-- Virtualized clip list -->
        <div class="lg:col-span-9 vs-card overflow-hidden">
          @if (items().length === 0) {
            <div class="p-8 text-center text-sm text-[var(--vs-muted)]">No queue items match the current filters.</div>
          } @else {
            <cdk-virtual-scroll-viewport [itemSize]="58" class="h-[520px] w-full">
              <div
                *cdkVirtualFor="let item of items(); trackBy: trackById"
                class="h-[58px] px-3 border-b border-[var(--vs-border)] flex items-center gap-3 text-sm"
              >
                <p-checkbox
                  [binary]="true"
                  [ngModel]="selected().has(item.filename)"
                  (ngModelChange)="toggleSelect(item.filename, $event)"
                  [attr.aria-label]="'Select ' + item.filename"
                />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2">
                    <span class="font-mono text-xs truncate">{{ item.filename }}</span>
                    @if (item.is_ro) {
                      <p-tag severity="danger" value="RO" />
                    }
                    @if (item.event_type === 'parking') {
                      <p-tag severity="info" value="P" />
                    }
                    @if (item.locked) {
                      <i class="pi pi-lock text-xs text-[var(--vs-warn)]" aria-label="Locked"></i>
                    }
                    @if (item.held) {
                      <p-tag severity="warn" [value]="item.stranded ? 'Stranded' : 'Held'" />
                    }
                  </div>
                  <div class="flex items-center gap-3 text-[11px] text-[var(--vs-muted)] mt-0.5">
                    <span>{{ formatBytes(item.remote_size) }}</span>
                    <span>{{ formatTime(item.recorded_at) }}</span>
                    @if (itemProgressPct(item.filename); as pct) {
                      <div class="w-28 h-1.5 rounded-full bg-[var(--vs-surface-alt)] overflow-hidden">
                        <div class="h-full bg-[var(--vs-accent)]" [style.width.%]="pct"></div>
                      </div>
                      <span>{{ pct }}%</span>
                    }
                  </div>
                </div>
                <p-tag [severity]="stateSeverity(item.state)" [value]="item.state" />
              </div>
            </cdk-virtual-scroll-viewport>
          }
        </div>
      </div>

      <!-- Manual import panel -->
      <div class="vs-card p-4 flex flex-col gap-3">
        <h2 class="text-sm font-semibold">Manual Import</h2>
        <div class="flex flex-wrap items-center gap-2">
          <input pInputText [(ngModel)]="importPath" placeholder="/recordings/import (optional override)" class="flex-1 min-w-56" />
          <p-button label="Scan Folder" icon="pi pi-search" size="small" severity="secondary" (onClick)="scanFolder()" />
          <p-button label="Ingest Folder" icon="pi pi-folder-open" size="small" (onClick)="ingestFolder()" />
          <label class="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[var(--vs-border)] text-xs cursor-pointer hover:bg-[var(--vs-surface-alt)]">
            <i class="pi pi-upload"></i>
            <span>Upload MP4s</span>
            <input type="file" accept=".mp4,.MP4" multiple class="sr-only" (change)="uploadFiles($event)" />
          </label>
        </div>
        @if (importStatus()) {
          <div class="text-xs text-[var(--vs-muted)]">{{ importStatus() }}</div>
        }
      </div>
    </div>
  `,
})
export class QueueComponent implements OnInit {
  private readonly http = inject(HttpClient);
  readonly ws = inject(WsProgressService);

  readonly days = signal<QueueDaySummaryDto[]>([]);
  readonly activeDay = signal<string | null>(null);
  readonly items = signal<QueueItemDto[]>([]);
  readonly search = signal('');
  readonly showDriving = signal(true);
  readonly showParking = signal(true);
  readonly showRo = signal(true);
  readonly selected = signal<Set<string>>(new Set());
  readonly notice = signal<string | null>(null);
  readonly importStatus = signal<string | null>(null);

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
    await this.reload();
  }

  trackById = (_idx: number, item: QueueItemDto) => item.id;

  itemProgressPct(filename: string): number | null {
    const p = this.ws.itemProgress()[filename];
    if (!p || !p.total_bytes) return null;
    return Math.min(100, Math.round((p.bytes_done / p.total_bytes) * 100));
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
            params: { per_page: '500', ...(this.search().trim() ? { search: this.search().trim() } : {}) },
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
      this.importStatus.set((err as { error?: { message?: string } })?.error?.message ?? 'Scan failed');
    }
  }

  async ingestFolder(): Promise<void> {
    try {
      await firstValueFrom(this.http.post('/api/import/ingest', { path: this.importPath || undefined }));
      this.importStatus.set('Folder ingest started in background.');
    } catch (err: unknown) {
      this.importStatus.set((err as { error?: { message?: string } })?.error?.message ?? 'Ingest failed');
    }
  }

  async uploadFiles(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const files = input.files ? [...input.files] : [];
    if (files.length === 0) return;
    let imported = 0;
    for (const f of files) {
      try {
        const res = await firstValueFrom(
          this.http.post<{ status: string }>('/api/import/upload', f, {
            headers: { 'X-Import-Path': f.name, 'X-Import-Size': String(f.size) },
          }),
        );
        if (res.status === 'imported') imported += 1;
      } catch {
        // Continue batch
      }
    }
    this.importStatus.set(`Uploaded ${files.length} file(s); ${imported} newly imported.`);
    input.value = '';
  }
}
