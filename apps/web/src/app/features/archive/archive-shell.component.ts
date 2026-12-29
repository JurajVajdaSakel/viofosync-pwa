import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { ArchiveSummaryDto } from '@viofosync/shared';
import { formatBytes } from '../../core/format';

@Component({
  selector: 'vs-archive-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-5xl mx-auto flex flex-col gap-4">
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-xl font-semibold">Archive &amp; 3-Channel Player</h1>
          <p class="text-sm text-[var(--vs-muted)]">Indexed recordings ready for Phase 2 collage playback &amp; global search</p>
        </div>
      </div>

      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="vs-card p-4">
          <div class="text-xs text-[var(--vs-muted)]">Indexed Clips</div>
          <div class="text-2xl font-semibold mt-1">{{ summary()?.clip_count ?? 0 }}</div>
        </div>
        <div class="vs-card p-4">
          <div class="text-xs text-[var(--vs-muted)]">Archive Size</div>
          <div class="text-2xl font-semibold mt-1">{{ formatBytes(summary()?.total_bytes) }}</div>
        </div>
        <div class="vs-card p-4">
          <div class="text-xs text-[var(--vs-muted)]">Recorded Days</div>
          <div class="text-2xl font-semibold mt-1">{{ summary()?.day_count ?? 0 }}</div>
        </div>
        <div class="vs-card p-4">
          <div class="text-xs text-[var(--vs-muted)]">Detected Anomalies</div>
          <div class="text-2xl font-semibold mt-1">{{ summary()?.anomaly_count ?? 0 }}</div>
        </div>
      </div>

      <div class="vs-card p-6 text-sm text-[var(--vs-muted)]">
        Fastify native <code class="px-1.5 py-0.5 rounded vs-surface-alt text-[var(--vs-fg)]">206 Partial Content</code> streaming is active at
        <code class="px-1.5 py-0.5 rounded vs-surface-alt text-[var(--vs-fg)]">/api/archive/clip/:id/video</code>.
        Phase 2 adds the synchronized 3-channel collage player, 540p scrub proxies, MapLibre speed-gradient routes, and global trip search.
      </div>
    </div>
  `,
})
export class ArchiveShellComponent implements OnInit {
  private readonly http = inject(HttpClient);
  readonly summary = signal<ArchiveSummaryDto | null>(null);
  readonly formatBytes = formatBytes;

  async ngOnInit(): Promise<void> {
    try {
      this.summary.set(await firstValueFrom(this.http.get<ArchiveSummaryDto>('/api/archive/summary')));
    } catch {
      // Non-fatal
    }
  }
}
