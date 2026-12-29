import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { CameraChannel } from '@viofosync/shared';
import { VsIconComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-collage-cell-overlay',
  imports: [VsIconComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="absolute top-2 left-2 right-2 flex items-center justify-between gap-1 z-30 pointer-events-none">
      <div class="flex items-center gap-1 pointer-events-auto">
        <span class="px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-semibold uppercase tracking-wide">
          {{ channel() }}
        </span>
        <button
          type="button"
          (click)="$event.stopPropagation(); mirrorToggle.emit()"
          class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] cursor-pointer"
          [class]="mirrored() ? 'bg-sky-500 text-white' : 'bg-black/65 text-white/85 hover:bg-black/90'"
          [vsTooltip]="'Flip ' + channel().toUpperCase() + ' camera horizontally'"
          [attr.aria-label]="'Mirror ' + channel()"
        >
          <vs-icon name="flip" [size]="11" />
          <span>Flip</span>
        </button>
      </div>

      <div class="flex items-center gap-1 pointer-events-auto">
        @if (slotIndex() > 0 && !solo()) {
          <button
            type="button"
            (click)="$event.stopPropagation(); makeHero.emit()"
            class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-black/70 hover:bg-emerald-600 text-white text-[10px] cursor-pointer"
            [vsTooltip]="'Set ' + channel().toUpperCase() + ' as main Hero camera'"
            [attr.aria-label]="'Set ' + channel() + ' as hero'"
          >
            <vs-icon name="crown" [size]="11" />
            <span>Hero</span>
          </button>
        }
        @if (canSwap() && !solo()) {
          <button
            type="button"
            (click)="$event.stopPropagation(); swapNext.emit()"
            class="inline-flex items-center justify-center p-1 rounded bg-black/70 hover:bg-sky-600 text-white cursor-pointer"
            [vsTooltip]="'Swap ' + channel().toUpperCase() + ' with the next slot'"
            [attr.aria-label]="'Swap ' + channel() + ' slot'"
          >
            <vs-icon name="swap" [size]="11" />
          </button>
        }
        <button
          type="button"
          (click)="$event.stopPropagation(); soloToggle.emit()"
          class="inline-flex items-center justify-center p-1 rounded bg-black/70 hover:bg-sky-600 text-white cursor-pointer"
          [vsTooltip]="solo() ? 'Return to collage layout' : 'Expand ' + channel().toUpperCase() + ' camera only'"
          [attr.aria-label]="solo() ? 'Exit solo view' : 'Solo ' + channel()"
        >
          <vs-icon [name]="solo() ? 'minimize' : 'maximize'" [size]="11" />
        </button>
      </div>
    </div>

    @if (showLoupe()) {
      <div
        class="pointer-events-none absolute w-28 h-28 rounded-full border-2 border-sky-400 shadow-lg z-30"
        [style.left.px]="loupeX() - 56"
        [style.top.px]="loupeY() - 56"
      ></div>
    }
  `,
})
export class CollageCellOverlayComponent {
  readonly channel = input.required<CameraChannel>();
  readonly slotIndex = input(0);
  readonly canSwap = input(false);
  readonly solo = input(false);
  readonly mirrored = input(false);
  readonly showLoupe = input(false);
  readonly loupeX = input(0);
  readonly loupeY = input(0);

  readonly mirrorToggle = output<void>();
  readonly makeHero = output<void>();
  readonly swapNext = output<void>();
  readonly soloToggle = output<void>();
}
