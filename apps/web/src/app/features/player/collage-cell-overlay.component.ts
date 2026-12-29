import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { CameraChannel } from '@viofosync/shared';

@Component({
  selector: 'vs-collage-cell-overlay',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="absolute top-2 left-2 flex items-center gap-1">
      <span class="px-1.5 py-0.5 rounded bg-black/70 text-white text-[10px] font-medium uppercase">
        {{ channel() }}
      </span>
      <button
        type="button"
        (click)="$event.stopPropagation(); mirrorToggle.emit()"
        class="px-1.5 py-0.5 rounded text-[10px] cursor-pointer"
        [class]="mirrored() ? 'bg-sky-500 text-white' : 'bg-black/60 text-white/80 hover:bg-black/80'"
        [attr.aria-label]="'Mirror ' + channel()"
      >
        Flip
      </button>
    </div>
    @if (showLoupe()) {
      <div
        class="pointer-events-none absolute w-28 h-28 rounded-full border-2 border-sky-400 shadow-lg"
        [style.left.px]="loupeX() - 56"
        [style.top.px]="loupeY() - 56"
      ></div>
    }
  `,
})
export class CollageCellOverlayComponent {
  readonly channel = input.required<CameraChannel>();
  readonly mirrored = input(false);
  readonly showLoupe = input(false);
  readonly loupeX = input(0);
  readonly loupeY = input(0);

  readonly mirrorToggle = output<void>();
}
