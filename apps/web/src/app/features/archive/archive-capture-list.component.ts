import { ScrollingModule } from '@angular/cdk/scrolling';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { ArchiveCaptureGroupDto } from '@viofosync/shared';
import { VsTagComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-archive-capture-list',
  imports: [ScrollingModule, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card overflow-hidden">
      @if (captures().length === 0) {
        <div class="p-6 text-center text-xs text-[var(--vs-muted)]">No captures for this day.</div>
      } @else {
        <cdk-virtual-scroll-viewport [itemSize]="66" class="h-[340px] w-full">
          <button
            type="button"
            *cdkVirtualFor="let cap of captures(); trackBy: trackByCap"
            (click)="selected.emit(cap.key_ts)"
            [vsTooltip]="'Play capture recorded at ' + formatClock(cap.key_ts)"
            class="w-full h-[66px] px-3 border-b border-[var(--vs-border)] flex items-center gap-3 text-left text-xs cursor-pointer"
            [class]="activeKeyTs() === cap.key_ts ? 'bg-[var(--vs-surface-alt)]' : 'hover:bg-[var(--vs-surface-alt)]/60'"
          >
            <img
              [src]="capThumb(cap)"
              alt="Capture thumbnail"
              loading="lazy"
              class="w-20 h-11 object-cover rounded bg-black shrink-0"
            />
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="font-mono font-medium">{{ formatClock(cap.key_ts) }}</span>
                @for (ch of cap.channels; track ch) {
                  <vs-tag severity="secondary" [value]="ch.toUpperCase()" />
                }
                @if (cap.kind !== 'normal') {
                  <vs-tag [severity]="cap.kind === 'ro' ? 'danger' : 'info'" [value]="cap.kind.toUpperCase()" />
                }
                @if (cap.anomalies.length > 0) {
                  <vs-tag severity="danger" value="Hard Brake" tooltip="Detected hard-braking GPS anomaly" />
                }
              </div>
              <div class="text-[11px] text-[var(--vs-muted)] mt-0.5">{{ Math.round(cap.duration_s) }}s</div>
            </div>
          </button>
        </cdk-virtual-scroll-viewport>
      }
    </div>
  `,
})
export class ArchiveCaptureListComponent {
  readonly captures = input<readonly ArchiveCaptureGroupDto[]>([]);
  readonly activeKeyTs = input<number | null>(null);
  readonly selected = output<number>();
  readonly Math = Math;

  trackByCap = (_i: number, c: ArchiveCaptureGroupDto) => c.key_ts;

  capThumb(cap: ArchiveCaptureGroupDto): string {
    const id = cap.slots.front?.id ?? Object.values(cap.slots)[0]?.id;
    return id ? `/api/archive/clip/${id}/thumb` : '';
  }

  formatClock(ts: number): string {
    return new Date(ts * 1000).toLocaleTimeString();
  }
}
