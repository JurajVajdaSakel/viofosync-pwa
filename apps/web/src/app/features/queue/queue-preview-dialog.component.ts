import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import { VsDialogComponent } from '../../shared/ui';

@Component({
  selector: 'vs-queue-preview-dialog',
  imports: [VsDialogComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <vs-dialog [(visible)]="visible" [header]="filename() ?? 'Remote Preview'" maxWidth="32rem">
      @if (failed()) {
        <p class="text-xs text-[var(--vs-muted)] py-6 text-center">Thumbnail unavailable from camera.</p>
      } @else if (src(); as url) {
        <img
          [src]="url"
          [alt]="filename() ?? 'Remote clip thumbnail'"
          class="w-full rounded-lg bg-black aspect-video object-contain"
          (error)="failed.set(true)"
        />
      }
    </vs-dialog>
  `,
})
export class QueuePreviewDialogComponent {
  readonly visible = model(false);
  readonly failed = model(false);
  readonly filename = input<string | null>(null);
  readonly src = computed(() => {
    const f = this.filename();
    return f ? `/api/queue/remote-thumb?filename=${encodeURIComponent(f)}` : null;
  });
}
