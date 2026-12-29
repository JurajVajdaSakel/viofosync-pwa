import { ChangeDetectionStrategy, Component } from '@angular/core';

@Component({
  selector: 'vs-exports-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-4xl mx-auto flex flex-col gap-4">
      <h1 class="text-xl font-semibold">Multi-Format Exports &amp; Evidence Bundles</h1>
      <div class="vs-card p-6 text-sm text-[var(--vs-muted)] flex flex-col gap-2">
        <p class="text-[var(--vs-fg)] font-medium">Scheduled for Phase 4</p>
        <p>
          Single-pass hardware-accelerated FFmpeg exports (H.264, 4K HEVC, AV1/WebM, &lt;25MB/&lt;50MB social presets,
          GIF/WebP loops, 3CH PNG plates, and SHA-256 Insurance Evidence ZIP bundles).
        </p>
      </div>
    </div>
  `,
})
export class ExportsShellComponent {}
