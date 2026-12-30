import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { QueueDaySummaryDto, QueueStateFilter } from '@viofosync/shared';
import { VsIconComponent, type VsIconName } from '../../shared/ui';
import { dayCountForTab } from './queue-helpers';

@Component({
  selector: 'vs-queue-day-sidebar',
  imports: [VsIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <aside
      class="vs-card p-2 flex lg:flex-col gap-1 overflow-x-auto lg:overflow-y-auto lg:max-h-[580px]"
      aria-label="Filter queue by day"
    >
      <button
        type="button"
        (click)="selectDay.emit(null)"
        class="text-left px-3 py-2 rounded-lg text-sm cursor-pointer shrink-0 flex items-center justify-between gap-2"
        [class]="allDaysClass()"
      >
        <span>All Days</span>
        <span class="text-xs text-[var(--vs-muted)] tabular-nums">{{ totalForTab() }}</span>
      </button>

      @for (row of dayRows(); track row.day) {
        <button
          type="button"
          (click)="selectDay.emit(row.day)"
          class="text-left px-3 py-2 rounded-lg text-sm cursor-pointer shrink-0 flex items-center justify-between gap-2"
          [class]="row.btnClass"
        >
          <span class="flex items-center gap-1.5 min-w-0">
            @if (row.downloading) {
              <span class="h-2 w-2 rounded-full bg-sky-500 animate-pulse shrink-0" aria-label="Downloading"></span>
            }
            <span class="truncate font-mono text-xs">{{ row.day }}</span>
          </span>
          <span class="flex items-center gap-1.5 shrink-0 tabular-nums">
            @if (row.failedBadge; as fb) {
              <span class="rounded px-1 py-0.5 text-[10px] font-semibold leading-none bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/35">
                {{ fb }}
              </span>
            }
            <span class="text-xs text-[var(--vs-muted)]">{{ row.countLabel }}</span>
          </span>
        </button>
      }

      @if (emptyToggleLabel(); as label) {
        <button
          type="button"
          (click)="toggleShowEmptyDays.emit()"
          class="text-left px-3 py-1.5 mt-1 rounded-lg text-[11px] text-[var(--vs-muted)] hover:text-[var(--vs-fg)] hover:bg-[var(--vs-surface-alt)] flex items-center gap-1 cursor-pointer shrink-0"
        >
          <vs-icon [name]="emptyToggleIcon()" [size]="12" />
          <span>{{ label }}</span>
        </button>
      }
    </aside>
  `,
})
export class QueueDaySidebarComponent {
  readonly days = input<readonly QueueDaySummaryDto[]>([]);
  readonly activeDay = input<string | null>(null);
  readonly activeTab = input.required<QueueStateFilter>();
  readonly heldOnly = input(false);
  readonly totalForTab = input(0);
  readonly activeDownloadDay = input<string | null>(null);
  readonly showEmptyDays = input(false);

  readonly selectDay = output<string | null>();
  readonly toggleShowEmptyDays = output<void>();

  readonly allDaysClass = computed(() =>
    this.activeDay() === null
      ? 'bg-[var(--vs-surface-alt)] text-[var(--vs-accent)] font-medium'
      : 'hover:bg-[var(--vs-surface-alt)]',
  );

  readonly dayRows = computed(() => {
    const tab = this.activeTab();
    const held = this.heldOnly();
    const cur = this.activeDay();
    const dlDay = this.activeDownloadDay();
    const showAll = this.showEmptyDays() || (!held && (tab === 'completed' || tab === 'all'));
    return this.days()
      .filter((d) => showAll || dayCountForTab(d, tab, held) > 0 || d.day === cur)
      .map((d) => ({
        day: d.day,
        downloading: d.downloading > 0 || dlDay === d.day,
        failedBadge: d.failed > 0 && tab !== 'failed' && !held ? `${d.failed}!` : null,
        countLabel:
          !held && tab === 'all'
            ? `${d.pending + d.downloading}/${d.total}`
            : String(dayCountForTab(d, tab, held)),
        btnClass:
          cur === d.day
            ? 'bg-[var(--vs-surface-alt)] text-[var(--vs-accent)] font-medium'
            : 'hover:bg-[var(--vs-surface-alt)]',
      }));
  });

  readonly hiddenEmptyCount = computed(() => {
    const tab = this.activeTab();
    const held = this.heldOnly();
    if (!held && (tab === 'completed' || tab === 'all')) return 0;
    const cur = this.activeDay();
    return this.days().filter((d) => dayCountForTab(d, tab, held) === 0 && d.day !== cur).length;
  });

  readonly emptyToggleLabel = computed(() => {
    const count = this.hiddenEmptyCount();
    if (count <= 0) return null;
    if (this.showEmptyDays()) return 'Hide empty days';
    return `Show ${count} empty ${count === 1 ? 'day' : 'days'}`;
  });

  readonly emptyToggleIcon = computed<VsIconName>(() =>
    this.showEmptyDays() ? 'chevron-down' : 'chevron-right',
  );
}
