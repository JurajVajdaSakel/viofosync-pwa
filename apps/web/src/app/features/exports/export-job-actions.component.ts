import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { VsButtonComponent, VsIconComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-export-job-actions',
  imports: [VsButtonComponent, VsIconComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-wrap items-center gap-1.5">
      @if (state() === 'running') {
        <vs-button icon="pause" size="xs" severity="secondary" tooltip="Pause FFmpeg render" ariaLabel="Pause" (clicked)="pause.emit()" />
      }
      @if (state() === 'paused') {
        <vs-button icon="play" size="xs" tooltip="Resume FFmpeg render" ariaLabel="Resume" (clicked)="resume.emit()" />
      }
      @if (state() === 'queued' || state() === 'running' || state() === 'paused') {
        <vs-button icon="stop" size="xs" severity="warn" tooltip="Cancel export job" ariaLabel="Cancel" (clicked)="cancel.emit()" />
      }
      @if (state() === 'done') {
        @if (previewable()) {
          <vs-button
            [label]="previewOpen() ? 'Hide' : 'Preview'"
            icon="eye"
            size="xs"
            severity="secondary"
            tooltip="Preview rendered file inline"
            (clicked)="togglePreview.emit()"
          />
        }
        <vs-button icon="share" size="xs" severity="secondary" tooltip="Create or manage expiring share links" ariaLabel="Share" (clicked)="share.emit()" />
        <a
          [href]="'/api/exports/' + jobId() + '/file'"
          vsTooltip="Download exported file to your device"
          class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--vs-accent)] text-[var(--vs-accent-fg)] text-[11px] font-medium"
        >
          <vs-icon name="download" [size]="12" />
          <span>Download</span>
        </a>
      }
      <vs-button icon="trash" size="xs" severity="danger" tooltip="Delete export job and rendered file" ariaLabel="Delete" (clicked)="remove.emit()" />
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
