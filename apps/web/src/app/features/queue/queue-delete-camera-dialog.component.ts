import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  input,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type { QueueItemDto } from '@viofosync/shared';
import { formatBytes } from '../../core/format';
import { VsButtonComponent, VsIconComponent } from '../../shared/ui';
import {
  analyzeCameraDeleteSelection,
  selectCameraDeleteFilenames,
  type QueueCameraDeletePlan,
} from './queue-helpers';

export interface QueueDeleteCameraConfirmEvent {
  readonly filenames: string[];
  readonly allowUnverified: boolean;
  readonly force: boolean;
}

interface SummaryRow {
  readonly label: string;
  readonly count: number;
  readonly tone: string;
}

function buildSummaryRows(plan: QueueCameraDeletePlan, protectedLabel: string): SummaryRow[] {
  const rows: SummaryRow[] = [];
  if (plan.verified > 0) {
    rows.push({
      label: 'Verified local copy on server',
      count: plan.verified,
      tone: 'font-medium text-emerald-700 dark:text-emerald-300',
    });
  }
  if (plan.undownloaded > 0) {
    rows.push({
      label: 'Not downloaded yet',
      count: plan.undownloaded,
      tone: 'font-medium text-rose-700 dark:text-rose-300',
    });
  }
  if (plan.protectedCount > 0) {
    rows.push({
      label: `Protected (${protectedLabel})`,
      count: plan.protectedCount,
      tone: 'font-medium text-amber-800 dark:text-amber-300',
    });
  }
  if (plan.alreadyGone > 0) {
    rows.push({ label: 'Already deleted from camera (skipped)', count: plan.alreadyGone, tone: 'text-[var(--vs-muted)]' });
  }
  if (plan.manual > 0) {
    rows.push({ label: 'Imported clips (not on camera, skipped)', count: plan.manual, tone: 'text-[var(--vs-muted)]' });
  }
  return rows;
}

@Component({
  selector: 'vs-queue-delete-camera-dialog',
  imports: [VsButtonComponent, VsIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog
      #dlg
      class="vs-native-dialog vs-card p-0 w-full max-w-[30rem] m-auto shadow-2xl overflow-hidden text-[var(--vs-fg)]"
      [attr.closedby]="'closerequest'"
      aria-labelledby="vs-delete-camera-title"
      (cancel)="onNativeCancel($event)"
      (close)="onNativeClose()"
    >
      <div class="flex flex-col max-h-[90dvh]">
        <div class="flex items-center justify-between gap-2 border-b border-[var(--vs-border)] px-4 py-3">
          <h1 id="vs-delete-camera-title" class="text-sm font-semibold">Delete from Camera SD Card</h1>
          <button
            type="button"
            class="rounded-md p-1 text-[var(--vs-muted)] hover:bg-[var(--vs-surface-alt)] hover:text-[var(--vs-fg)] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            aria-label="Close dialog"
            [disabled]="deleting()"
            (click)="cancel()"
          >
            <vs-icon name="close" [size]="14" />
          </button>
        </div>

        <div class="p-4 overflow-y-auto flex flex-col gap-3 text-xs">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--vs-muted)] tabular-nums">
            <span class="font-medium text-[var(--vs-fg)]">{{ selectionSummary() }}</span>
            <span>{{ sizeSummary() }}</span>
          </div>

          <div class="rounded-lg border border-[var(--vs-border)] bg-[var(--vs-surface-alt)]/50 p-3 flex flex-col gap-1.5">
            @for (row of summaryRows(); track row.label) {
              <div class="flex items-center justify-between">
                <span>{{ row.label }}</span>
                <span class="tabular-nums" [class]="row.tone">{{ row.count }}</span>
              </div>
            }
          </div>

          @if (cameraOffline()) {
            <div class="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <vs-icon name="alert" [size]="14" class="mt-0.5 shrink-0" />
              <span>Camera appears offline — delete will still attempt to connect.</span>
            </div>
          }

          @if (plan().activeDownloadingFilename; as activeFile) {
            <div class="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-sky-700 dark:text-sky-200 flex items-start gap-2">
              <vs-icon name="alert" [size]="14" class="mt-0.5 shrink-0" />
              <span>Will stop active download <span class="font-mono break-all">{{ activeFile }}</span> before deleting.</span>
            </div>
          }

          @if (plan().undownloaded > 0) {
            <div class="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-rose-700 dark:text-rose-200 flex flex-col gap-1.5">
              <p id="vs-delete-unverified-warn" class="font-medium">
                {{ plan().undownloaded }} selected clip(s) have not been downloaded to the server. Deleting them from the camera SD card is permanent and cannot be undone.
              </p>
              <p class="text-[11px] opacity-90">
                Tip: to stop downloading while keeping footage on the SD card, cancel and use Skip instead.
              </p>
            </div>

            <label for="vs-allow-unverified" class="flex items-start gap-2.5 cursor-pointer select-none leading-snug">
              <input
                id="vs-allow-unverified"
                type="checkbox"
                class="mt-0.5 h-4 w-4 accent-[var(--vs-danger)] cursor-pointer shrink-0"
                [checked]="allowUnverified()"
                [disabled]="deleting()"
                aria-describedby="vs-delete-unverified-warn"
                (change)="allowUnverified.set($any($event.target).checked)"
              />
              <span>
                Permanently delete {{ plan().undownloaded }} undownloaded clip(s) from the camera SD card without saving a copy
              </span>
            </label>
          }

          @if (plan().protectedCount > 0) {
            <label for="vs-include-protected" class="flex items-start gap-2.5 cursor-pointer select-none leading-snug">
              <input
                id="vs-include-protected"
                type="checkbox"
                class="mt-0.5 h-4 w-4 accent-[var(--vs-warn)] cursor-pointer shrink-0"
                [checked]="includeProtected()"
                [disabled]="deleting()"
                (change)="includeProtected.set($any($event.target).checked)"
              />
              <span>Include protected clips ({{ protectedLabel() }})</span>
            </label>
          }

          @if (effectiveCount() === 0 && plan().deletableCount > 0) {
            <p class="text-[11px] text-[var(--vs-muted)]">
              Check the confirmation box(es) above to enable deletion.
            </p>
          }
        </div>

        <div class="flex items-center justify-end gap-2 border-t border-[var(--vs-border)] px-4 py-3 bg-[var(--vs-surface-alt)]/30">
          <button
            type="button"
            autofocus
            class="inline-flex items-center justify-center rounded-lg border border-[var(--vs-border)] bg-[var(--vs-surface-alt)] px-2.5 py-1.5 text-xs font-medium text-[var(--vs-fg)] hover:brightness-110 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            [disabled]="deleting()"
            (click)="cancel()"
          >
            Cancel
          </button>
          <vs-button
            [label]="confirmLabel()"
            icon="trash"
            size="sm"
            severity="danger"
            [loading]="deleting()"
            [disabled]="effectiveCount() === 0 || deleting()"
            (clicked)="submit()"
          />
        </div>
      </div>
    </dialog>
  `,
})
export class QueueDeleteCameraDialogComponent {
  readonly open = model(false);
  readonly items = input<readonly QueueItemDto[]>([]);
  readonly deleting = input(false);
  readonly cameraOffline = input(false);
  readonly confirmed = output<QueueDeleteCameraConfirmEvent>();

  private readonly dialogRef = viewChild<ElementRef<HTMLDialogElement>>('dlg');

  readonly allowUnverified = signal(false);
  readonly includeProtected = signal(false);

  readonly plan = computed(() => analyzeCameraDeleteSelection(this.items()));
  readonly protectedLabel = computed(() => {
    const p = this.plan();
    const parts: string[] = [];
    if (p.ro > 0) parts.push(`${p.ro} RO event`);
    if (p.locked > 0) parts.push(`${p.locked} locked`);
    return parts.join(', ');
  });
  readonly summaryRows = computed(() => buildSummaryRows(this.plan(), this.protectedLabel()));
  readonly selectionSummary = computed(() =>
    this.items().length === 1 ? this.items()[0].filename : `${this.plan().deletableCount} clip(s) eligible for camera delete`,
  );
  readonly sizeSummary = computed(() => formatBytes(this.plan().deletableBytes));
  readonly effectiveFilenames = computed(() =>
    selectCameraDeleteFilenames(this.items(), {
      allowUnverified: this.allowUnverified(),
      includeProtected: this.includeProtected(),
    }),
  );
  readonly effectiveCount = computed(() => this.effectiveFilenames().length);
  readonly confirmLabel = computed(() => {
    if (this.deleting()) return 'Deleting…';
    const count = this.effectiveCount();
    if (count === 0) return 'Delete from Camera';
    return this.allowUnverified() && this.plan().undownloaded > 0
      ? `Permanently delete ${count} clip(s)`
      : `Delete ${count} verified clip(s)`;
  });

  constructor() {
    effect(() => {
      const dlg = this.dialogRef()?.nativeElement;
      if (!dlg) return;
      if (this.open()) {
        this.allowUnverified.set(false);
        this.includeProtected.set(false);
        if (!dlg.open) dlg.showModal();
      } else if (dlg.open) {
        dlg.close();
      }
    });
  }

  onNativeCancel(ev: Event): void {
    if (this.deleting()) ev.preventDefault();
  }

  onNativeClose(): void {
    const dlg = this.dialogRef()?.nativeElement;
    if (dlg) dlg.returnValue = '';
    if (this.open()) this.open.set(false);
  }

  cancel(): void {
    if (!this.deleting()) this.open.set(false);
  }

  submit(): void {
    const filenames = this.effectiveFilenames();
    if (filenames.length === 0 || this.deleting()) return;
    this.confirmed.emit({
      filenames,
      allowUnverified: this.allowUnverified(),
      force: this.includeProtected(),
    });
  }
}
