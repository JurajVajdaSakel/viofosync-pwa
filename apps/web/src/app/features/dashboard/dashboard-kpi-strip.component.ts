import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { DashboardDto, ItemProgressPayload, SyncStatusPayload } from '@viofosync/shared';
import { formatBytes } from '../../core/format';
import {
  VsButtonComponent,
  VsIconComponent,
  VsProgressComponent,
  VsTagComponent,
} from '../../shared/ui';
import type { VsSeverity } from '../../shared/ui/vs-button.component';
import { formatEtaShort, formatRelativeTime, storageSeverity, syncBadgeState } from './dashboard-helpers';

@Component({
  selector: 'vs-dashboard-kpi-strip',
  imports: [RouterLink, VsButtonComponent, VsIconComponent, VsProgressComponent, VsTagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
      <!-- 1. Dashcam & Sync -->
      <div class="vs-card p-3 flex flex-col gap-2 min-w-0">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 text-xs font-medium text-[var(--vs-muted)]">
            <vs-icon name="activity" [size]="14" />
            <span>Dashcam &amp; Sync</span>
          </div>
          <vs-tag [severity]="syncSeverity()" [value]="syncLabel()" />
        </div>

        <div class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs">
          @if (sync().source) {
            <span class="capitalize font-medium text-[var(--vs-fg)]">{{ sync().source }} link</span>
          }
          @if (sync().camera_voltage_v !== null && sync().camera_voltage_v !== undefined) {
            <span class="font-mono text-[var(--vs-fg)]">{{ sync().camera_voltage_v!.toFixed(1) }}V</span>
          }
          @if (sync().camera_acc_connected !== null && sync().camera_acc_connected !== undefined) {
            <span class="text-[var(--vs-muted)]">ACC {{ sync().camera_acc_connected ? 'On' : 'Off' }}</span>
          }
          @if (sync().camera_ssd_free_bytes !== null && sync().camera_ssd_free_bytes !== undefined) {
            <span class="text-[var(--vs-muted)]">SSD {{ formatBytes(sync().camera_ssd_free_bytes) }} free</span>
          }
        </div>

        <div class="flex items-center justify-between gap-2 text-[11px] text-[var(--vs-muted)]">
          <span>Last: {{ formatRelativeTime(sync().last_cycle_at) }}</span>
          <span>Next: {{ formatRelativeTime(sync().next_cycle_at) }}</span>
        </div>

        @if (sync().active_file && activeProgress(); as prog) {
          <div class="pt-1.5 border-t border-[var(--vs-border)] flex flex-col gap-1">
            <div class="flex items-center justify-between gap-2 text-[11px]">
              <span class="font-mono truncate min-w-0" [title]="sync().active_file ?? ''">{{ sync().active_file }}</span>
              <span class="shrink-0 text-[var(--vs-muted)] tabular-nums">{{ activePct() }}%</span>
            </div>
            <vs-progress [value]="activePct()" />
            <div class="flex items-center justify-between gap-2 text-[10px] text-[var(--vs-muted)] tabular-nums">
              <span>{{ formatSpeedBps(prog.speed_bps) }}</span>
              <span>{{ formatEta(prog.eta_s) }}</span>
            </div>
          </div>
        }
      </div>

      <!-- 2. Download Queue -->
      <div class="vs-card p-3 flex flex-col gap-2 min-w-0">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 text-xs font-medium text-[var(--vs-muted)]">
            <vs-icon name="list" [size]="14" />
            <span>Download Queue</span>
          </div>
          @if (dashboard().queue.failed_count > 0) {
            <vs-tag severity="danger" [value]="dashboard().queue.failed_count + ' failed'" />
          }
        </div>

        <div class="flex items-baseline gap-2">
          <span class="text-xl font-semibold tabular-nums leading-none">{{ pendingCount() }}</span>
          <span class="text-xs text-[var(--vs-muted)]">pending · {{ formatBytes(pendingBytes()) }}</span>
        </div>

        <div class="text-[11px] text-[var(--vs-muted)]">
          {{ dashboard().queue.done_today_count }} downloaded today
          @if (dashboard().queue.skipped_count > 0) {
            <span> · {{ dashboard().queue.skipped_count }} skipped</span>
          }
        </div>

        <div class="mt-auto pt-1 flex flex-wrap items-center gap-1.5">
          <vs-button
            label="Prioritize 2h"
            icon="bolt"
            size="xs"
            severity="secondary"
            [loading]="prioritizing()"
            tooltip="Move recordings from the last 2 hours to the front of the queue"
            (clicked)="prioritizeRecent.emit()"
          />
          @if (dashboard().queue.failed_count > 0) {
            <vs-button
              label="Retry Failed"
              icon="refresh"
              size="xs"
              severity="danger"
              [loading]="retrying()"
              tooltip="Re-queue all failed downloads"
              (clicked)="retryFailed.emit()"
            />
          }
          <a
            routerLink="/queue"
            class="ml-auto text-[11px] font-medium text-[var(--vs-accent)] hover:underline whitespace-nowrap"
          >
            Open Queue
          </a>
        </div>
      </div>

      <!-- 3. NAS Storage -->
      <div class="vs-card p-3 flex flex-col gap-2 min-w-0">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 text-xs font-medium text-[var(--vs-muted)]">
            <vs-icon name="hard-drive" [size]="14" />
            <span>NAS Storage</span>
          </div>
          <vs-tag
            [severity]="storSev()"
            [value]="dashboard().storage.used_pct !== null ? dashboard().storage.used_pct!.toFixed(1) + '%' : '—'"
          />
        </div>

        <div class="flex items-baseline gap-1.5 min-w-0">
          <span class="text-xl font-semibold tabular-nums leading-none">{{ formatBytes(dashboard().storage.used_bytes) }}</span>
          <span class="text-xs text-[var(--vs-muted)] truncate">/ {{ formatBytes(dashboard().storage.total_bytes) }}</span>
        </div>

        <div
          class="h-2 w-full overflow-hidden rounded-full bg-[var(--vs-surface-alt)]"
          role="progressbar"
          [attr.aria-valuenow]="storageBarPct()"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-label="Storage usage"
        >
          <div
            class="h-full rounded-full transition-[width] duration-200"
            [class]="storageBarClass()"
            [style.width.%]="storageBarPct()"
          ></div>
        </div>

        <div class="mt-auto flex items-center justify-between gap-2 text-[11px] text-[var(--vs-muted)]">
          <span>
            {{ dashboard().storage.mode === 'quota' ? 'Quota' : 'Filesystem' }}
            @if (dashboard().storage.max_days) {
              <span> · {{ dashboard().storage.max_days }}d retention</span>
            }
          </span>
          <a routerLink="/settings" class="font-medium text-[var(--vs-accent)] hover:underline whitespace-nowrap">Settings</a>
        </div>
      </div>

      <!-- 4. Archive Overview -->
      <div class="vs-card p-3 flex flex-col gap-2 min-w-0">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 text-xs font-medium text-[var(--vs-muted)]">
            <vs-icon name="video" [size]="14" />
            <span>Archive Overview</span>
          </div>
          @if (dashboard().archive.anomaly_count > 0) {
            <vs-tag severity="warn" [value]="dashboard().archive.anomaly_count + ' events'" />
          }
        </div>

        <div class="flex items-baseline gap-2">
          <span class="text-xl font-semibold tabular-nums leading-none">{{ dashboard().archive.clip_count }}</span>
          <span class="text-xs text-[var(--vs-muted)]">clips · {{ dashboard().archive.day_count }} days</span>
        </div>

        <div class="text-[11px] text-[var(--vs-muted)]">
          {{ formatBytes(dashboard().archive.total_bytes) }} archived
        </div>

        <div class="mt-auto flex items-center justify-between gap-2 text-[11px]">
          @if (dashboard().archive.latest_day; as latest) {
            <a
              routerLink="/archive"
              [queryParams]="{ day: latest }"
              class="font-mono text-[var(--vs-accent)] hover:underline truncate"
            >
              Latest: {{ latest }}
            </a>
          } @else {
            <span class="text-[var(--vs-muted)]">No clips yet</span>
          }
          <a routerLink="/archive" class="font-medium text-[var(--vs-accent)] hover:underline whitespace-nowrap">Archive</a>
        </div>
      </div>
    </div>
  `,
})
export class DashboardKpiStripComponent {
  readonly dashboard = input.required<DashboardDto>();
  readonly sync = input.required<SyncStatusPayload>();
  readonly activeProgress = input<ItemProgressPayload | null>(null);
  readonly retrying = input(false);
  readonly prioritizing = input(false);

  readonly retryFailed = output<void>();
  readonly prioritizeRecent = output<void>();

  readonly formatBytes = formatBytes;
  readonly formatRelativeTime = formatRelativeTime;

  readonly syncBadge = computed(() => syncBadgeState(this.sync()));
  readonly syncLabel = computed(() => this.syncBadge().label);
  readonly syncSeverity = computed<VsSeverity>(() => this.syncBadge().severity);

  readonly pendingCount = computed(() => {
    const d = this.dashboard();
    return d.camera_id === null ? this.sync().pending_count : d.queue.pending_count;
  });

  readonly pendingBytes = computed(() => {
    const d = this.dashboard();
    return d.camera_id === null ? this.sync().pending_bytes : d.queue.pending_bytes;
  });

  readonly activePct = computed(() => {
    const prog = this.activeProgress();
    if (!prog || prog.total_bytes <= 0) return 0;
    return Math.min(100, Math.round((prog.bytes_done / prog.total_bytes) * 100));
  });

  readonly storSev = computed<VsSeverity>(() => storageSeverity(this.dashboard().storage));
  readonly storageBarPct = computed(() =>
    Math.max(0, Math.min(100, this.dashboard().storage.used_pct ?? 0)),
  );
  readonly storageBarClass = computed(() => {
    const sev = this.storSev();
    if (sev === 'danger') return 'bg-[var(--vs-danger)]';
    if (sev === 'warn') return 'bg-[var(--vs-warn)]';
    return 'bg-[var(--vs-accent)]';
  });

  formatSpeedBps(bps: number): string {
    if (!Number.isFinite(bps) || bps <= 0) return '—';
    return `${formatBytes(bps)}/s`;
  }

  formatEta(etaS: number | null): string {
    return formatEtaShort(etaS);
  }
}
