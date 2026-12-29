import { ChangeDetectionStrategy, Component } from '@angular/core';

@Component({
  selector: 'vs-editor-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-4xl mx-auto flex flex-col gap-4">
      <h1 class="text-xl font-semibold">Studio NLE Timeline Editor</h1>
      <div class="vs-card p-6 text-sm text-[var(--vs-muted)] flex flex-col gap-2">
        <p class="text-[var(--vs-fg)] font-medium">Scheduled for Phase 3</p>
        <p>
          PrimeNG Splitter studio workspace with live multi-cam/collage compositor, audio waveform &amp; GPS speed curve
          tracks, anomaly pins, mute &amp; privacy blur boxes, and server-persisted <code class="px-1 py-0.5 rounded vs-surface-alt">editor_projects</code>.
        </p>
      </div>
    </div>
  `,
})
export class EditorShellComponent {}
