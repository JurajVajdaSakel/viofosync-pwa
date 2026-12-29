import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export type VsMessageSeverity = 'info' | 'success' | 'warn' | 'error';

const MSG_CLASS: Record<VsMessageSeverity, string> = {
  info: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-200',
  success: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200',
  warn: 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200',
  error: 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-200',
};

@Component({
  selector: 'vs-message',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div [class]="cls()" role="status"><ng-content /></div>`,
})
export class VsMessageComponent {
  readonly severity = input<VsMessageSeverity>('info');
  readonly cls = computed(() => `rounded-lg border px-3 py-2 text-xs ${MSG_CLASS[this.severity()]}`);
}
