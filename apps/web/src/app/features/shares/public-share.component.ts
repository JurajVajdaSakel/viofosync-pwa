import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import type { PublicShareInfoDto } from '@viofosync/shared';
import { formatBytes } from '../../core/format';
import { shareFileOrLink } from '../../core/pwa-media';
import { VsButtonComponent, VsIconComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-public-share',
  imports: [VsButtonComponent, VsIconComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="min-h-screen flex items-center justify-center p-4 bg-[var(--vs-bg)] text-[var(--vs-fg)]">
      <div class="vs-card w-full max-w-3xl p-5 flex flex-col gap-4">
        @if (error()) {
          <div class="text-center py-8 flex flex-col items-center gap-2">
            <vs-icon name="link" [size]="32" />
            <h1 class="text-lg font-semibold">Share Link Unavailable</h1>
            <p class="text-sm text-[var(--vs-muted)]">{{ error() }}</p>
          </div>
        } @else if (info(); as s) {
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 class="text-lg font-semibold">{{ s.title }}</h1>
              <div class="text-xs text-[var(--vs-muted)] flex flex-wrap gap-2 mt-0.5">
                <span>Expires {{ formatExpiry(s.expires_at) }}</span>
                @if (s.output_bytes) {
                  <span>· {{ formatBytes(s.output_bytes) }}</span>
                }
                @if (s.max_downloads !== null) {
                  <span>· {{ s.downloads }}/{{ s.max_downloads }} downloads</span>
                }
              </div>
            </div>
            <vs-tag severity="info" [value]="'.' + s.ext.toUpperCase()" tooltip="Shared file format" />
          </div>

          @if (isPreviewable(s.ext)) {
            <div class="rounded-lg overflow-hidden bg-black flex items-center justify-center">
              @if (isImage(s.ext)) {
                <img [src]="fileUrl(true)" alt="Shared clip preview" class="max-h-[480px] object-contain" />
              } @else {
                <video [src]="fileUrl(true)" controls playsinline class="w-full max-h-[480px]"></video>
              }
            </div>
          }

          <div class="flex flex-wrap justify-end gap-2">
            <vs-button label="Share" icon="share" severity="secondary" size="sm" tooltip="Share via system share sheet or copy link" (clicked)="nativeShare(s)" />
            <a
              [href]="fileUrl(false)"
              vsTooltip="Download this file directly"
              class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--vs-accent)] text-[var(--vs-accent-fg)] text-xs font-medium"
            >
              <vs-icon name="download" [size]="13" />
              <span>Download</span>
            </a>
          </div>
        } @else {
          <div class="text-center py-8 text-sm text-[var(--vs-muted)]">Loading shared clip...</div>
        }
      </div>
    </div>
  `,
})
export class PublicShareComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);

  readonly info = signal<PublicShareInfoDto | null>(null);
  readonly error = signal<string | null>(null);
  readonly formatBytes = formatBytes;
  private token = '';

  async ngOnInit(): Promise<void> {
    this.token = this.route.snapshot.paramMap.get('token') ?? '';
    try {
      const data = await firstValueFrom(
        this.http.get<PublicShareInfoDto>(`/api/shares/public/${encodeURIComponent(this.token)}`),
      );
      this.info.set(data);
    } catch {
      this.error.set('This link has expired, reached its download limit, or was revoked.');
    }
  }

  fileUrl(inline: boolean): string {
    return `/api/shares/public/${encodeURIComponent(this.token)}/file${inline ? '?inline=1' : ''}`;
  }

  isPreviewable(ext: string): boolean {
    return ext !== 'zip';
  }

  isImage(ext: string): boolean {
    return ['png', 'gif', 'webp'].includes(ext);
  }

  formatExpiry(ts: number): string {
    return new Date(ts * 1000).toLocaleString();
  }

  async nativeShare(s: PublicShareInfoDto): Promise<void> {
    await shareFileOrLink({
      title: s.title,
      fileUrl: this.fileUrl(true),
      filename: `${s.title.replace(/\s+/g, '_')}.${s.ext}`,
      mime: s.mime,
      knownBytes: s.output_bytes ?? undefined,
      shareUrl: typeof window !== 'undefined' ? window.location.href : undefined,
    });
  }
}
