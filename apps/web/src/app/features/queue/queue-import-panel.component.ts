import { HttpClient, HttpEventType } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { apiErrorMsg } from '../../core/format';
import { VsButtonComponent, VsIconComponent, VsTagComponent, VsTooltipDirective, type VsIconName } from '../../shared/ui';

@Component({
  selector: 'vs-queue-import-panel',
  imports: [FormsModule, VsButtonComponent, VsIconComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="vs-card flex flex-col border-2 transition-colors overflow-hidden"
      [class]="cardBorderClass()"
      (dragover)="onDragOver($event)"
      (dragleave)="dragOver.set(false)"
      (drop)="onDrop($event)"
    >
      <button
        type="button"
        (click)="expanded.set(!expanded())"
        [attr.aria-expanded]="isOpen()"
        class="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-[var(--vs-surface-alt)]/40 transition-colors cursor-pointer"
      >
        <div class="flex items-center gap-2 min-w-0">
          <vs-icon [name]="toggleIcon()" [size]="15" class="text-[var(--vs-muted)]" />
          <h2 class="text-sm font-semibold">Manual Import</h2>
          @if (uploadBadge(); as badge) {
            <vs-tag severity="info" [value]="badge" />
          }
        </div>
        <span class="text-[11px] text-[var(--vs-muted)]">{{ headerHint() }}</span>
      </button>

      @if (isOpen()) {
        <div class="px-4 pb-4 pt-1 flex flex-col gap-3 border-t border-[var(--vs-border)]">
          <div class="flex flex-wrap items-center gap-2 pt-2">
            <input type="text" [(ngModel)]="importPath" placeholder="/recordings/import (optional override)" class="vs-input flex-1 min-w-56" vsTooltip="Folder path inside the container to scan for MP4 files" />
            <vs-button label="Scan Folder" icon="search" size="sm" severity="secondary" tooltip="Preview MP4 clips found in the import folder" (clicked)="scanFolder()" />
            <vs-button label="Ingest Folder" icon="folder-open" size="sm" tooltip="Copy recognized clips from the import folder into the archive" (clicked)="ingestFolder()" />
            <label
              vsTooltip="Upload MP4 clips directly from your browser"
              class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--vs-border)] text-xs cursor-pointer hover:bg-[var(--vs-surface-alt)]"
            >
              <vs-icon name="upload" [size]="13" />
              <span>Upload MP4s</span>
              <input type="file" accept=".mp4,.MP4" multiple class="sr-only" (change)="uploadFiles($event)" />
            </label>
          </div>
          @if (uploadProgress(); as up) {
            <div class="flex flex-col gap-1 text-xs">
              <div class="flex items-center justify-between text-[var(--vs-muted)]">
                <span class="truncate font-mono">Uploading {{ up.index }}/{{ up.total }}: {{ up.filename }}</span>
                <span class="font-mono shrink-0 ml-2">{{ up.pct }}%</span>
              </div>
              <div class="h-1.5 w-full rounded-full bg-[var(--vs-surface-alt)] overflow-hidden">
                <div class="h-full bg-[var(--vs-accent)] transition-all" [style.width.%]="up.pct"></div>
              </div>
            </div>
          }
          @if (importStatus(); as st) {
            <div class="text-xs text-[var(--vs-muted)]">{{ st }}</div>
          }
        </div>
      }
    </div>
  `,
})
export class QueueImportPanelComponent {
  private readonly http = inject(HttpClient);
  readonly expanded = signal(false);
  readonly importStatus = signal<string | null>(null);
  readonly dragOver = signal(false);
  readonly uploadProgress = signal<{ filename: string; pct: number; index: number; total: number } | null>(null);
  importPath = '';

  readonly isOpen = computed(() => this.expanded() || Boolean(this.uploadProgress()));
  readonly toggleIcon = computed<VsIconName>(() => (this.isOpen() ? 'chevron-down' : 'chevron-right'));
  readonly cardBorderClass = computed(() =>
    this.dragOver() ? 'border-[var(--vs-accent)] bg-[var(--vs-surface-alt)]/50' : 'border-transparent',
  );
  readonly headerHint = computed(() =>
    this.isOpen() ? 'Drag and drop .MP4 clips here or pick files' : 'Drop .MP4 files here or click to expand',
  );
  readonly uploadBadge = computed(() => {
    const up = this.uploadProgress();
    return up ? `Uploading ${up.index}/${up.total} · ${up.pct}%` : null;
  });

  async scanFolder(): Promise<void> {
    try {
      const res = await firstValueFrom(
        this.http.post<{ recognised: unknown[]; present_count: number; skipped_count: number }>(
          '/api/import/scan',
          { path: this.importPath || undefined },
        ),
      );
      this.importStatus.set(
        `Found ${res.recognised.length} clips (${res.present_count} already archived, ${res.skipped_count} ignored).`,
      );
    } catch (err: unknown) {
      this.importStatus.set(apiErrorMsg(err, 'Scan failed'));
    }
  }

  async ingestFolder(): Promise<void> {
    try {
      await firstValueFrom(this.http.post('/api/import/ingest', { path: this.importPath || undefined }));
      this.importStatus.set('Folder ingest started in background.');
    } catch (err: unknown) {
      this.importStatus.set(apiErrorMsg(err, 'Ingest failed'));
    }
  }

  onDragOver(ev: DragEvent): void {
    ev.preventDefault();
    this.dragOver.set(true);
  }

  onDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.dragOver.set(false);
    const files = [...(ev.dataTransfer?.files ?? [])].filter((f) => f.name.toLowerCase().endsWith('.mp4'));
    if (files.length > 0) {
      this.expanded.set(true);
      void this.uploadBatch(files);
    }
  }

  uploadFiles(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    const files = input.files ? [...input.files] : [];
    input.value = '';
    if (files.length > 0) {
      this.expanded.set(true);
      void this.uploadBatch(files);
    }
  }

  private uploadOneFile(f: File, index: number, total: number): Promise<string> {
    return new Promise((resolve, reject) => {
      this.http
        .post<{ status: string }>('/api/import/upload', f, {
          observe: 'events',
          reportProgress: true,
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Import-Path': f.name,
            'X-Import-Size': String(f.size),
          },
        })
        .subscribe({
          next: (event) => {
            if (event.type === HttpEventType.UploadProgress) {
              const denom = event.total || f.size || 1;
              this.uploadProgress.set({ filename: f.name, pct: Math.min(100, Math.round((event.loaded / denom) * 100)), index, total });
            } else if (event.type === HttpEventType.Response) {
              resolve(event.body?.status ?? 'error');
            }
          },
          error: reject,
        });
    });
  }

  private async uploadBatch(files: readonly File[]): Promise<void> {
    let imported = 0;
    try {
      for (let i = 0; i < files.length; i++) {
        this.uploadProgress.set({ filename: files[i].name, pct: 0, index: i + 1, total: files.length });
        try {
          const status = await this.uploadOneFile(files[i], i + 1, files.length);
          if (status === 'imported') imported += 1;
        } catch {
          // Continue batch
        }
      }
      this.importStatus.set(`Uploaded ${files.length} file(s); ${imported} newly imported.`);
    } finally {
      this.uploadProgress.set(null);
    }
  }
}
