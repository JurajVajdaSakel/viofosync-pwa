import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { VsIconComponent, type VsIconName } from './vs-icon.component';
import { VsTooltipDirective } from './vs-tooltip.directive';

export type VsSeverity = 'primary' | 'secondary' | 'info' | 'success' | 'warn' | 'danger';
export type VsButtonSize = 'xs' | 'sm' | 'md';

const SOLID_CLASS: Record<VsSeverity, string> = {
  primary: 'bg-[var(--vs-accent)] text-[var(--vs-accent-fg)] border-transparent hover:brightness-110',
  secondary: 'bg-[var(--vs-surface-alt)] text-[var(--vs-fg)] border-[var(--vs-border)] hover:brightness-110',
  info: 'bg-sky-500/20 text-sky-300 border-sky-500/40 hover:bg-sky-500/30',
  success: 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30',
  warn: 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/40 hover:bg-amber-500/30',
  danger: 'bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-500/40 hover:bg-rose-500/30',
};

const TEXT_CLASS: Record<VsSeverity, string> = {
  primary: 'bg-transparent border-transparent text-[var(--vs-accent)] hover:bg-[var(--vs-surface-alt)]',
  secondary: 'bg-transparent border-transparent text-[var(--vs-muted)] hover:bg-[var(--vs-surface-alt)] hover:text-[var(--vs-fg)]',
  info: 'bg-transparent border-transparent text-sky-500 hover:bg-sky-500/15',
  success: 'bg-transparent border-transparent text-[var(--vs-ok)] hover:bg-emerald-500/15',
  warn: 'bg-transparent border-transparent text-[var(--vs-warn)] hover:bg-amber-500/15',
  danger: 'bg-transparent border-transparent text-[var(--vs-danger)] hover:bg-rose-500/15',
};

const SIZE_CLASS: Record<VsButtonSize, string> = {
  xs: 'px-2 py-1 text-[11px] gap-1',
  sm: 'px-2.5 py-1.5 text-xs gap-1.5',
  md: 'px-3.5 py-2 text-sm gap-2',
};

@Component({
  selector: 'vs-button',
  imports: [VsIconComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex shrink-0' },
  template: `
    <button
      [type]="type()"
      [disabled]="disabled() || loading()"
      [attr.aria-label]="ariaLabel() || label() || null"
      [vsTooltip]="tooltip()"
      [class]="btnClass()"
      (click)="onClick($event)"
    >
      @if (loading()) {
        <vs-icon name="loader" [size]="iconSize()" [spin]="true" />
      } @else if (icon(); as ic) {
        <vs-icon [name]="ic" [size]="iconSize()" />
      }
      @if (label()) {
        <span class="whitespace-nowrap">{{ label() }}</span>
      }
    </button>
  `,
})
export class VsButtonComponent {
  readonly label = input<string | null>(null);
  readonly icon = input<VsIconName | null>(null);
  readonly severity = input<VsSeverity>('primary');
  readonly size = input<VsButtonSize>('sm');
  readonly loading = input(false);
  readonly disabled = input(false);
  readonly text = input(false);
  readonly fluid = input(false);
  readonly type = input<'button' | 'submit'>('button');
  readonly tooltip = input<string | null>(null);
  readonly ariaLabel = input<string | null>(null);

  readonly clicked = output<MouseEvent>();

  readonly iconSize = computed(() => (this.size() === 'md' ? 15 : this.size() === 'sm' ? 13 : 12));
  readonly btnClass = computed(() => {
    const tone = this.text() ? TEXT_CLASS[this.severity()] : SOLID_CLASS[this.severity()];
    const width = this.fluid() ? 'w-full' : '';
    return `inline-flex items-center justify-center rounded-lg border font-medium transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${SIZE_CLASS[this.size()]} ${tone} ${width}`;
  });

  onClick(ev: MouseEvent): void {
    if (!this.disabled() && !this.loading()) this.clicked.emit(ev);
  }
}
