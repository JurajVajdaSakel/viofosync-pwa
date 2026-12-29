import { ChangeDetectionStrategy, Component, HostListener, input, model } from '@angular/core';
import { VsIconComponent } from './vs-icon.component';
import { VsTooltipDirective } from './vs-tooltip.directive';

@Component({
  selector: 'vs-dialog',
  imports: [VsIconComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible()) {
      <div
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[1px]"
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="header()"
        (click)="onBackdropClick($event)"
      >
        <div
          class="vs-card w-full shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]"
          [style.maxWidth]="maxWidth()"
        >
          <div class="flex items-center justify-between gap-2 border-b border-[var(--vs-border)] px-4 py-3">
            <h2 class="text-sm font-semibold">{{ header() }}</h2>
            <button
              type="button"
              class="rounded-md p-1 text-[var(--vs-muted)] hover:bg-[var(--vs-surface-alt)] hover:text-[var(--vs-fg)] cursor-pointer"
              aria-label="Close dialog"
              vsTooltip="Close (Esc)"
              (click)="visible.set(false)"
            >
              <vs-icon name="close" [size]="14" />
            </button>
          </div>
          <div class="p-4 overflow-y-auto">
            <ng-content />
          </div>
        </div>
      </div>
    }
  `,
})
export class VsDialogComponent {
  readonly visible = model(false);
  readonly header = input('');
  readonly maxWidth = input('28rem');

  @HostListener('document:keydown.escape')
  onEsc(): void {
    if (this.visible()) this.visible.set(false);
  }

  onBackdropClick(ev: MouseEvent): void {
    if (ev.target === ev.currentTarget) this.visible.set(false);
  }
}
