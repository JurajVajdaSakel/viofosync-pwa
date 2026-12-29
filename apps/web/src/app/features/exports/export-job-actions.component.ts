import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { ButtonModule } from 'primeng/button';

@Component({
  selector: 'vs-export-job-actions',
  imports: [ButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex items-center gap-1.5">
      @if (state() === 'running') {
        <p-button icon="pi pi-pause" size="small" severity="secondary" ariaLabel="Pause" (onClick)="pause.emit()" />
      }
      @if (state() === 'paused') {
        <p-button icon="pi pi-play" size="small" ariaLabel="Resume" (onClick)="resume.emit()" />
      }
      @if (state() === 'queued' || state() === 'running' || state() === 'paused') {
        <p-button icon="pi pi-stop" size="small" severity="warn" ariaLabel="Cancel" (onClick)="cancel.emit()" />
      }
      @if (state() === 'done') {
        @if (previewable()) {
          <p-button
            [label]="previewOpen() ? 'Hide' : 'Preview'"
            icon="pi pi-eye"
            size="small"
            severity="secondary"
            (onClick)="togglePreview.emit()"
          />
        }
        <p-button icon="pi pi-share-alt" size="small" severity="secondary" ariaLabel="Share" (onClick)="share.emit()" />
        <a
          [href]="'/api/exports/' + jobId() + '/file'"
          class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[var(--vs-accent)] text-white text-xs"
        >
          <i class="pi pi-download"></i>
          <span>Download</span>
        </a>
      }
      <p-button icon="pi pi-trash" size="small" severity="danger" ariaLabel="Delete" (onClick)="remove.emit()" />
    </div>
  `,
})
export class ExportJobActionsComponent {
  readonly jobId = input.required<number>();
  readonly state = input.required<string>();
  readonly previewable = input(false);
  readonly previewOpen = input(false);

  readonly pause = output<void>();
  readonly resume = output<void>();
  readonly cancel = output<void>();
  readonly togglePreview = output<void>();
  readonly share = output<void>();
  readonly remove = output<void>();
}
