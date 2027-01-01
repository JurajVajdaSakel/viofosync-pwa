import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { formatBytes } from '../../core/format';
import { VsButtonComponent } from '../../shared/ui';

@Component({
  selector: 'vs-queue-bulk-bar',
  imports: [VsButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--vs-border)]">
      <span class="text-xs font-medium text-[var(--vs-accent)] mr-1 tabular-nums">{{ summaryLabel() }}</span>
      <vs-button label="Download Next" size="xs" icon="arrow-up" tooltip="Force download selected clips next regardless of scope" (clicked)="downloadNext.emit()" />
      <vs-button label="Top" size="xs" severity="secondary" tooltip="Move selected clips to top of queue" (clicked)="prioritizeTop.emit()" />
      <vs-button label="Retry" size="xs" icon="refresh" severity="secondary" tooltip="Re-queue selected failed or skipped clips" (clicked)="retry.emit()" />
      <vs-button label="Skip" size="xs" severity="secondary" tooltip="Skip downloading selected clips" (clicked)="skip.emit()" />
      <vs-button label="Unskip" size="xs" severity="secondary" tooltip="Re-enable skipped clips" (clicked)="unskip.emit()" />
      <vs-button label="Lock" size="xs" severity="secondary" tooltip="Protect selected clips from retention eviction" (clicked)="lock.emit()" />
      <vs-button label="Unlock" size="xs" severity="secondary" tooltip="Allow retention eviction on selected clips" (clicked)="unlock.emit()" />
      <vs-button
        label="Delete from Camera"
        size="xs"
        severity="danger"
        icon="trash"
        [loading]="deleting()"
        [disabled]="!canDeleteCamera() || deleting()"
        [tooltip]="deleteCameraTooltip()"
        (clicked)="deleteCamera.emit()"
      />
      <vs-button label="Clear" size="xs" severity="secondary" [text]="true" (clicked)="clear.emit()" />
    </div>
  `,
})
export class QueueBulkBarComponent {
  readonly selectedCount = input.required<number>();
  readonly selectedBytes = input.required<number>();
  readonly deleting = input(false);
  readonly canDeleteCamera = input(true);
  readonly deleteCameraTooltip = input('Delete selected clips from the camera SD card');

  readonly downloadNext = output<void>();
  readonly prioritizeTop = output<void>();
  readonly retry = output<void>();
  readonly skip = output<void>();
  readonly unskip = output<void>();
  readonly lock = output<void>();
  readonly unlock = output<void>();
  readonly deleteCamera = output<void>();
  readonly clear = output<void>();

  readonly summaryLabel = computed(
    () => `${this.selectedCount()} selected (${formatBytes(this.selectedBytes())})`,
  );
}
