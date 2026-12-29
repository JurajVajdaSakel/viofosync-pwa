import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';
import { VsTooltipDirective } from './vs-tooltip.directive';

@Component({
  selector: 'vs-toggle',
  imports: [VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex items-center shrink-0' },
  template: `
    <button
      type="button"
      role="switch"
      [attr.aria-checked]="checked()"
      [attr.aria-label]="ariaLabel() || null"
      [disabled]="disabled()"
      [vsTooltip]="tooltip()"
      (click)="toggle()"
      class="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      [class]="checked() ? 'bg-[var(--vs-accent)]' : 'bg-[var(--vs-border)]'"
    >
      <span
        class="pointer-events-none inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform"
        [class]="checked() ? 'translate-x-4' : 'translate-x-0.5'"
      ></span>
    </button>
  `,
})
export class VsToggleComponent {
  readonly checked = model(false);
  readonly disabled = input(false);
  readonly tooltip = input<string | null>(null);
  readonly ariaLabel = input<string | null>(null);

  toggle(): void {
    if (!this.disabled()) this.checked.update((v) => !v);
  }
}
