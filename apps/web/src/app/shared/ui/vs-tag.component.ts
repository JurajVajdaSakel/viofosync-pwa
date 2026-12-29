import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { VsSeverity } from './vs-button.component';
import { VsTooltipDirective } from './vs-tooltip.directive';

const TAG_CLASS: Record<VsSeverity, string> = {
  primary: 'bg-[var(--vs-accent)]/20 text-[var(--vs-accent)] border-[var(--vs-accent)]/40',
  secondary: 'bg-[var(--vs-surface-alt)] text-[var(--vs-muted)] border-[var(--vs-border)]',
  info: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35',
  success: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
  warn: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
  danger: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
};

@Component({
  selector: 'vs-tag',
  imports: [VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex shrink-0' },
  template: `<span [class]="cls()" [vsTooltip]="tooltip()">{{ value() }}</span>`,
})
export class VsTagComponent {
  readonly value = input<string | number>('');
  readonly severity = input<VsSeverity>('secondary');
  readonly tooltip = input<string | null>(null);
  readonly cls = computed(
    () => `inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold leading-tight whitespace-nowrap ${TAG_CLASS[this.severity()]}`,
  );
}
