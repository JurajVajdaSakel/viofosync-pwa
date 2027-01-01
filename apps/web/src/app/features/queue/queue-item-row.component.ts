import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { ItemProgressPayload, QueueItemDto, QueueSortMode } from '@viofosync/shared';
import { formatBytes, formatTime } from '../../core/format';
import { VsIconComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';
import {
  buildItemBadges,
  buildRowActions,
  buildRowSubline,
  formatEta,
  stateSeverity,
  stateTagLabel,
  type QueueRowAction,
  type QueueRowActionId,
} from './queue-helpers';

const ACTION_TONE_CLASS: Record<QueueRowAction['tone'], string> = {
  default: 'text-[var(--vs-muted)] hover:text-[var(--vs-fg)] hover:bg-[var(--vs-surface-alt)]',
  accent: 'text-[var(--vs-muted)] hover:text-[var(--vs-accent)] hover:bg-[var(--vs-surface-alt)]',
  warn: 'text-[var(--vs-warn)] hover:bg-[var(--vs-surface-alt)]',
  danger: 'text-rose-700 dark:text-rose-300 hover:bg-rose-500/15',
};

@Component({
  selector: 'vs-queue-item-row',
  imports: [VsIconComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-[70px]' },
  template: `
    <div class="h-[70px] px-3 border-b border-[var(--vs-border)] flex items-center gap-3 text-sm" [class]="rowClass()">
      <input
        type="checkbox"
        [checked]="selected()"
        (change)="selectedChange.emit($any($event.target).checked)"
        [attr.aria-label]="'Select ' + item().filename"
        class="h-4 w-4 accent-[var(--vs-accent)] cursor-pointer shrink-0"
      />

      <div class="min-w-0 flex-1 flex flex-col gap-1">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="font-mono text-xs truncate">{{ item().filename }}</span>
          @for (badge of badges(); track badge.label) {
            <vs-tag [severity]="badge.severity" [value]="badge.label" />
          }
          @if (item().locked) {
            <vs-icon name="lock" [size]="12" class="text-[var(--vs-warn)]" vsTooltip="Locked against auto-eviction" />
          }
        </div>

        <div class="flex items-center gap-2.5 text-[11px] text-[var(--vs-muted)] min-w-0 overflow-hidden">
          <span class="tabular-nums whitespace-nowrap shrink-0">{{ sizeLabel() }}</span>
          <span class="whitespace-nowrap shrink-0">{{ timeLabel() }}</span>

          @if (progressInfo(); as info) {
            <div class="flex items-center gap-1.5 shrink-0">
              <div class="w-24 h-1.5 rounded-full bg-[var(--vs-surface-alt)] overflow-hidden">
                <div class="h-full bg-[var(--vs-accent)]" [style.width.%]="info.pct"></div>
              </div>
              <span class="tabular-nums">{{ info.pct }}%</span>
              <span class="font-mono">{{ info.detail }}</span>
            </div>
          } @else if (subline(); as sub) {
            <span
              class="truncate min-w-0 max-w-md"
              [class]="sub.danger ? 'text-rose-700 dark:text-rose-300' : ''"
              [vsTooltip]="sub.tooltip"
            >
              {{ sub.text }}
            </span>
          }
        </div>
      </div>

      <div class="flex items-center gap-0.5 shrink-0">
        @for (act of actions(); track act.id) {
          <button
            type="button"
            (click)="action.emit(act.id)"
            class="p-1.5 rounded-md cursor-pointer"
            [class]="actionBtnClass(act.tone)"
            [attr.aria-label]="act.label"
            [vsTooltip]="act.tooltip"
          >
            <vs-icon [name]="act.icon" [size]="14" />
          </button>
        }
      </div>

      <vs-tag [severity]="severity()" [value]="tagLabel()" />
    </div>
  `,
})
export class QueueItemRowComponent {
  readonly item = input.required<QueueItemDto>();
  readonly selected = input(false);
  readonly progress = input<ItemProgressPayload | null>(null);
  readonly sortMode = input<QueueSortMode>('order');
  readonly pendingRank = input<number | null>(null);

  readonly selectedChange = output<boolean>();
  readonly action = output<QueueRowActionId>();

  readonly sizeLabel = computed(() => formatBytes(this.item().remote_size));
  readonly timeLabel = computed(() => formatTime(this.item().recorded_at));
  readonly badges = computed(() => buildItemBadges(this.item(), true));
  readonly actions = computed(() => buildRowActions(this.item()));
  readonly severity = computed(() => stateSeverity(this.item().state));
  readonly tagLabel = computed(() => stateTagLabel(this.item()));
  readonly subline = computed(() =>
    buildRowSubline(this.item(), this.sortMode(), this.pendingRank()),
  );

  readonly rowClass = computed(() => {
    const st = this.item().state;
    if (st === 'failed') return 'bg-rose-500/[0.03]';
    if (st === 'downloading') return 'bg-[var(--vs-accent)]/[0.04]';
    return '';
  });

  readonly progressInfo = computed(() => {
    if (this.item().state !== 'downloading') return null;
    const p = this.progress();
    if (!p || !p.total_bytes) return null;
    const pct = Math.min(100, Math.round((p.bytes_done / p.total_bytes) * 100));
    const parts: string[] = [];
    if (p.speed_bps > 0) parts.push(`${formatBytes(p.speed_bps)}/s`);
    const eta = formatEta(p.eta_s);
    if (eta) parts.push(`ETA ${eta}`);
    return { pct, detail: parts.join(' · ') };
  });

  actionBtnClass(tone: QueueRowAction['tone']): string {
    return ACTION_TONE_CLASS[tone];
  }
}
