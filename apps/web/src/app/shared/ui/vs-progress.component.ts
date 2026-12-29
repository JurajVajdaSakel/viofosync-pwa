import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

@Component({
  selector: 'vs-progress',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="h-2 w-full overflow-hidden rounded-full bg-[var(--vs-surface-alt)]" role="progressbar" [attr.aria-valuenow]="pct()" aria-valuemin="0" aria-valuemax="100">
      <div class="h-full rounded-full bg-[var(--vs-accent)] transition-[width] duration-200" [style.width.%]="pct()"></div>
    </div>
  `,
})
export class VsProgressComponent {
  readonly value = input<number>(0);
  readonly pct = computed(() => Math.max(0, Math.min(100, this.value())));
}
