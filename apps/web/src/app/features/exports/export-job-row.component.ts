import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import type { ExportJobDto } from '@viofosync/shared';
import { formatBytes } from '../../core/format';
import { WsProgressService } from '../../core/ws-progress.service';
import { VsProgressComponent, VsTagComponent } from '../../shared/ui';
import { ExportJobActionsComponent } from './export-job-actions.component';
import { ExportShareDialogComponent } from './export-share-dialog.component';

const SEVERITY_MAP: Record<string, 'success' | 'info' | 'warn' | 'danger' | 'secondary'> = {
  done: 'success',
  running: 'info',
  paused: 'warn',
  failed: 'danger',
  cancelled: 'secondary',
  queued: 'secondary',
};

@Component({
  selector: 'vs-export-job-row',
  imports: [ExportJobActionsComponent, ExportShareDialogComponent, VsProgressComponent, VsTagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-3 flex flex-col gap-2 text-xs">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2 min-w-0">
          <span class="font-semibold truncate">{{ job().title || 'Export #' + job().id }}</span>
          <vs-tag [severity]="severity()" [value]="liveState().toUpperCase()" />
          <vs-tag severity="secondary" [value]="job().preset" />
          @if (job().encoder) {
            <span class="font-mono text-[10px] text-[var(--vs-muted)]">{{ job().encoder }}</span>
          }
          @if (job().output_bytes) {
            <span class="text-[11px] text-[var(--vs-muted)]">{{ formatBytes(job().output_bytes!) }}</span>
          }
        </div>
        <vs-export-job-actions
          [jobId]="job().id"
          [state]="liveState()"
          [previewable]="isPreviewable()"
          [previewOpen]="previewOpen()"
          (pause)="pause.emit(job().id)"
          (resume)="resume.emit(job().id)"
          (cancel)="cancel.emit(job().id)"
          (togglePreview)="previewOpen.update((v) => !v)"
          (share)="shareOpen.set(true)"
          (remove)="remove.emit(job().id)"
        />
      </div>
      <vs-export-share-dialog
        [jobId]="job().id"
        [jobTitle]="job().title || 'Export #' + job().id"
        [(visible)]="shareOpen"
      />

      @if (liveState() === 'running' || liveState() === 'paused' || liveState() === 'queued') {
        <div class="flex items-center gap-2">
          <vs-progress [value]="livePct()" class="flex-1" />
          <span class="font-mono text-[11px] text-[var(--vs-muted)] w-9 text-right">{{ livePct() }}%</span>
        </div>
      }
      @if (job().error) {
        <div class="text-[11px] text-[var(--vs-danger)] font-mono truncate">{{ job().error }}</div>
      }
      @if (previewOpen() && liveState() === 'done') {
        <div class="rounded-lg overflow-hidden bg-black max-h-80 flex items-center justify-center">
          @if (isImagePreset()) {
            <img [src]="'/api/exports/' + job().id + '/file?inline=1'" alt="Export preview" class="max-h-80 object-contain" />
          } @else {
            <video [src]="'/api/exports/' + job().id + '/file?inline=1'" controls playsinline class="max-h-80 w-full"></video>
          }
        </div>
      }
    </div>
  `,
})
export class ExportJobRowComponent {
  private readonly ws = inject(WsProgressService);

  readonly job = input.required<ExportJobDto>();
  readonly pause = output<number>();
  readonly resume = output<number>();
  readonly cancel = output<number>();
  readonly remove = output<number>();

  readonly previewOpen = signal(false);
  readonly shareOpen = signal(false);
  readonly formatBytes = formatBytes;

  readonly liveTick = computed(() => this.ws.exportProgress()[this.job().id] ?? null);
  readonly liveState = computed(() => this.liveTick()?.state ?? this.job().state);
  readonly livePct = computed(() => Math.round((this.liveTick()?.progress ?? this.job().progress) * 100));
  readonly severity = computed(() => SEVERITY_MAP[this.liveState()] ?? 'secondary');
  readonly isImagePreset = computed(() => ['snapshot_3ch_png', 'loop_gif', 'loop_webp'].includes(this.job().preset));
  readonly isPreviewable = computed(() => this.job().preset !== 'evidence_zip');
}
