import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { BlurBox } from '@viofosync/shared';

interface DragState {
  id: string;
  mode: 'move' | 'resize';
  startX: number;
  startY: number;
  orig: BlurBox;
  rectW: number;
  rectH: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

@Component({
  selector: 'vs-editor-blur-overlay',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (box of boxes(); track box.id) {
      <div
        class="vs-gesture-surface absolute border-2 border-amber-400/90 bg-slate-900/20 cursor-move select-none"
        [style.left.%]="box.x * 100"
        [style.top.%]="box.y * 100"
        [style.width.%]="box.w * 100"
        [style.height.%]="box.h * 100"
        [style.backdrop-filter]="'blur(' + box.strength + 'px)'"
        (pointerdown)="startDrag($event, box, 'move')"
        (pointermove)="onDragMove($event)"
        (pointerup)="endDrag()"
        (pointercancel)="endDrag()"
      >
        <span class="absolute -top-4 left-0 rounded bg-amber-500 px-1 text-[9px] font-semibold text-black">
          Blur {{ box.strength }}px
        </span>
        <button
          type="button"
          aria-label="Resize blur region"
          class="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 rounded-sm bg-amber-400 border border-black cursor-nwse-resize"
          (pointerdown)="$event.stopPropagation(); startDrag($event, box, 'resize')"
        ></button>
      </div>
    }
  `,
})
export class EditorBlurOverlayComponent {
  readonly boxes = input<readonly BlurBox[]>([]);
  readonly boxUpdated = output<BlurBox>();

  private drag: DragState | null = null;

  startDrag(ev: PointerEvent, box: BlurBox, mode: 'move' | 'resize'): void {
    const el = (ev.currentTarget as HTMLElement).closest('[data-blur-stage]') as HTMLElement | null;
    const rect = el?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    ev.preventDefault();
    const host = (ev.currentTarget as HTMLElement).closest('.vs-gesture-surface') as HTMLElement | null;
    host?.setPointerCapture?.(ev.pointerId);
    this.drag = {
      id: box.id,
      mode,
      startX: ev.clientX,
      startY: ev.clientY,
      orig: { ...box },
      rectW: rect.width,
      rectH: rect.height,
    };
  }

  onDragMove(ev: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    const dx = (ev.clientX - d.startX) / d.rectW;
    const dy = (ev.clientY - d.startY) / d.rectH;
    if (d.mode === 'move') {
      const nextX = clamp01(Math.min(1 - d.orig.w, d.orig.x + dx));
      const nextY = clamp01(Math.min(1 - d.orig.h, d.orig.y + dy));
      this.boxUpdated.emit({ ...d.orig, x: Number(nextX.toFixed(4)), y: Number(nextY.toFixed(4)) });
      return;
    }
    const nextW = Math.max(0.05, Math.min(1 - d.orig.x, d.orig.w + dx));
    const nextH = Math.max(0.05, Math.min(1 - d.orig.y, d.orig.h + dy));
    this.boxUpdated.emit({ ...d.orig, w: Number(nextW.toFixed(4)), h: Number(nextH.toFixed(4)) });
  }

  endDrag(): void {
    this.drag = null;
  }
}
