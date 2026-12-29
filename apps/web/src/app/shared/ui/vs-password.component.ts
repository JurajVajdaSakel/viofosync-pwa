import { ChangeDetectionStrategy, Component, input, model, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { VsIconComponent } from './vs-icon.component';
import { VsTooltipDirective } from './vs-tooltip.directive';

@Component({
  selector: 'vs-password',
  imports: [FormsModule, VsIconComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block w-full min-w-0' },
  template: `
    <div class="relative w-full">
      <input
        [type]="revealed() ? 'text' : 'password'"
        [ngModel]="value()"
        (ngModelChange)="value.set($event)"
        [placeholder]="placeholder()"
        [attr.autocomplete]="autocomplete() || null"
        [attr.aria-label]="placeholder() || 'Password'"
        class="vs-input w-full pr-8"
      />
      <button
        type="button"
        class="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--vs-muted)] hover:text-[var(--vs-fg)] cursor-pointer"
        [attr.aria-label]="revealed() ? 'Hide password' : 'Show password'"
        [vsTooltip]="revealed() ? 'Hide password' : 'Show password'"
        (click)="revealed.update((v) => !v)"
      >
        <vs-icon [name]="revealed() ? 'eye-off' : 'eye'" [size]="13" />
      </button>
    </div>
  `,
})
export class VsPasswordComponent {
  readonly value = model('');
  readonly placeholder = input('');
  readonly autocomplete = input('');
  readonly revealed = signal(false);
}
