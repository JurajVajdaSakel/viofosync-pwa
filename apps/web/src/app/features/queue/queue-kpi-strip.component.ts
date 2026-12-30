import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { QueueStateFilter, QueueSummaryDto, SyncStatusPayload } from '@viofosync/shared';
import { formatBytes } from '../../core/format';
import { VsIconComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';
import { formatRelativeTime, syncBadgeState } from '../dashboard/dashboard-helpers';

@Component({
  selector: 'vs-queue-kpi-strip',
  imports: [VsIconComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="vs-card p-3 flex flex-col gap-1 min-w-0">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-[var(--vs-muted)]">Active Link</span>
          <vs-tag [severity]="syncBadge().severity" [value]="syncBadge().label" />
        </div>
        <div class="text-lg font-semibold capitalize leading-tight mt-0.5 truncate">{{ linkValue() }}</div>
        <div class="text-[11px] tabular-nums truncate" [class]="linkSublineClass()">{{ linkSubline() }}</div>
      </div>

      <button
        type="button"
        (click)="selectTab.emit('pending')"
        class="vs-card p-3 flex flex-col gap-1 text-left transition-colors hover:border-[var(--vs-accent)]/60 cursor-pointer min-w-0"
        [class]="pendingCardClass()"
        vsTooltip="Filter queue to pending clips"
      >
        <div class="flex items-center justify-between gap-2 w-full">
          <span class="text-xs text-[var(--vs-muted)]">Pending Backlog</span>
          @if (heldTag(); as tag) {
            <vs-tag severity="warn" [value]="tag" />
          }
        </div>
        <div class="flex items-baseline gap-2 min-w-0">
          <span class="text-xl font-semibold tabular-nums leading-tight">{{ pendingTotalCount() }}</span>
          <span class="text-xs text-[var(--vs-muted)] tabular-nums truncate">{{ formatBytes(pendingTotalBytes()) }}</span>
        </div>
        <div class="text-[11px] text-[var(--vs-muted)] truncate">{{ pendingSubline() }}</div>
      </button>

      <button
        type="button"
        (click)="selectTab.emit('failed')"
        class="vs-card p-3 flex flex-col gap-1 text-left transition-colors cursor-pointer min-w-0"
        [class]="failedCardClass()"
        vsTooltip="Filter queue to failed clips"
      >
        <div class="flex items-center justify-between gap-2 w-full">
          <span class="text-xs" [class]="failedLabelClass()">Failed</span>
          @if (failedCount() > 0) {
            <vs-icon name="alert" [size]="13" class="text-rose-700 dark:text-rose-300" />
          }
        </div>
        <div class="text-xl font-semibold tabular-nums leading-tight" [class]="failedValueClass()">{{ failedCount() }}</div>
        <div class="text-[11px] text-[var(--vs-muted)] truncate">{{ failedSubline() }}</div>
      </button>

      <div class="vs-card p-3 flex flex-col gap-1 min-w-0 transition-colors" [class]="completedCardClass()">
        <button
          type="button"
          (click)="selectTab.emit('completed')"
          class="flex flex-col gap-0.5 text-left cursor-pointer w-full"
          vsTooltip="Filter queue to completed clips"
        >
          <span class="text-xs text-[var(--vs-muted)]">Completed &amp; Skipped</span>
          <div class="flex items-baseline gap-2 min-w-0">
            <span class="text-xl font-semibold tabular-nums leading-tight">{{ doneToday() }}</span>
            <span class="text-xs text-[var(--vs-muted)]">today</span>
          </div>
        </button>
        <div class="flex items-center gap-2 text-[11px] text-[var(--vs-muted)] tabular-nums">
          <button type="button" (click)="selectTab.emit('completed')" class="hover:text-[var(--vs-accent)] cursor-pointer">
            {{ completedTotal() }} total
          </button>
          <span>&middot;</span>
          <button type="button" (click)="selectTab.emit('skipped')" class="hover:text-[var(--vs-accent)] cursor-pointer">
            {{ skippedTotal() }} skipped
          </button>
        </div>
      </div>
    </div>
  `,
})
export class QueueKpiStripComponent {
  readonly sync = input.required<SyncStatusPayload>();
  readonly summary = input<QueueSummaryDto | null>(null);
  readonly activeTab = input.required<QueueStateFilter>();
  readonly activeSpeedBps = input<number | null>(null);
  readonly backlogEta = input<string | null>(null);
  readonly pendingTotalCount = input(0);
  readonly pendingTotalBytes = input(0);

  readonly selectTab = output<QueueStateFilter>();

  readonly formatBytes = formatBytes;
  readonly syncBadge = computed(() => syncBadgeState(this.sync()));
  readonly failedCount = computed(() => this.summary()?.failed ?? 0);
  readonly doneToday = computed(() => this.summary()?.done_today ?? 0);
  readonly completedTotal = computed(() => this.summary()?.completed ?? 0);
  readonly skippedTotal = computed(() => this.summary()?.skipped ?? 0);

  readonly linkValue = computed(() => {
    const s = this.sync();
    if (s.source) return s.source;
    return s.dashcam_online === false ? 'Offline' : 'None';
  });

  readonly linkSubline = computed(() => {
    const bps = this.activeSpeedBps();
    if (bps) return `${formatBytes(bps)}/s`;
    const s = this.sync();
    return s.next_cycle_at ? `Next ${formatRelativeTime(s.next_cycle_at)}` : `Last ${formatRelativeTime(s.last_cycle_at)}`;
  });

  readonly linkSublineClass = computed(() =>
    this.activeSpeedBps() ? 'font-mono text-[var(--vs-accent)]' : 'text-[var(--vs-muted)]',
  );

  readonly heldTag = computed(() => {
    const held = this.summary()?.held ?? 0;
    return held > 0 ? `${held} held` : null;
  });

  readonly pendingCardClass = computed(() =>
    this.activeTab() === 'pending' ? 'border-[var(--vs-accent)]/70 bg-[var(--vs-accent)]/5' : '',
  );

  readonly pendingSubline = computed(() => {
    const eta = this.backlogEta();
    const dl = this.summary()?.downloading ?? 0;
    if (dl > 0 && eta) return `${dl} downloading · ~${eta} left`;
    if (dl > 0) return `${dl} transferring now`;
    if (eta) return `~${eta} remaining`;
    return 'Click to view pending clips';
  });

  readonly failedCardClass = computed(() => {
    if (this.failedCount() > 0) return 'border-rose-500/50 bg-rose-500/5 hover:border-rose-500';
    return this.activeTab() === 'failed' ? 'border-[var(--vs-accent)]/70' : 'hover:border-[var(--vs-accent)]/60';
  });

  readonly failedLabelClass = computed(() =>
    this.failedCount() > 0 ? 'text-rose-700 dark:text-rose-300 font-medium' : 'text-[var(--vs-muted)]',
  );

  readonly failedValueClass = computed(() =>
    this.failedCount() > 0 ? 'text-rose-700 dark:text-rose-300' : '',
  );

  readonly failedSubline = computed(() =>
    this.failedCount() > 0 ? 'Click to inspect & retry' : 'No failed clips',
  );

  readonly completedCardClass = computed(() => {
    const tab = this.activeTab();
    return tab === 'completed' || tab === 'skipped' ? 'border-[var(--vs-accent)]/70' : '';
  });
}
