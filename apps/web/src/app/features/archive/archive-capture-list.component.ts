import { ScrollingModule } from '@angular/cdk/scrolling';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { summarizeCaptureAnomalies, type ArchiveCaptureGroupDto } from '@viofosync/shared';
import { VsButtonComponent, VsIconComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';

export type ArchiveBatchAction = 'lock' | 'unlock' | 'delete' | 'proxy' | 'editor' | 'clear';

@Component({
  selector: 'vs-archive-capture-list',
  imports: [ScrollingModule, VsButtonComponent, VsIconComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card overflow-hidden flex flex-col">
      @if (selectedKeys().size > 0) {
        <div class="px-3 py-2 border-b border-[var(--vs-border)] bg-[var(--vs-surface-alt)] flex flex-wrap items-center gap-1.5 text-xs">
          <span class="font-medium mr-1">{{ selectedKeys().size }} selected</span>
          <vs-button label="Lock" icon="lock" size="xs" severity="secondary" tooltip="Protect selected captures from retention eviction" (clicked)="batchAction.emit('lock')" />
          <vs-button label="Unlock" size="xs" severity="secondary" tooltip="Allow retention eviction on selected captures" (clicked)="batchAction.emit('unlock')" />
          <vs-button label="Build Proxy" size="xs" severity="secondary" tooltip="Generate 540p scrub proxies for selected captures" (clicked)="batchAction.emit('proxy')" />
          <vs-button label="Open in Editor" icon="scissors" size="xs" severity="secondary" tooltip="Open selection in the Studio NLE editor" (clicked)="batchAction.emit('editor')" />
          <vs-button label="Delete" icon="trash" size="xs" severity="danger" tooltip="Delete unlocked clips in selected captures" (clicked)="batchAction.emit('delete')" />
          <vs-button label="Clear" size="xs" severity="secondary" [text]="true" (clicked)="batchAction.emit('clear')" />
        </div>
      }

      @if (captures().length === 0) {
        <div class="p-6 text-center text-xs text-[var(--vs-muted)]">No captures for this day.</div>
      } @else {
        <cdk-virtual-scroll-viewport [itemSize]="66" class="h-[340px] w-full">
          <div
            *cdkVirtualFor="let cap of captures(); trackBy: trackByCap"
            (click)="selected.emit(cap.key_ts)"
            [vsTooltip]="'Play capture recorded at ' + formatClock(cap.key_ts)"
            class="w-full h-[66px] px-3 border-b border-[var(--vs-border)] flex items-center gap-3 text-left text-xs cursor-pointer"
            [class]="activeKeyTs() === cap.key_ts ? 'bg-[var(--vs-surface-alt)]' : 'hover:bg-[var(--vs-surface-alt)]/60'"
          >
            <input
              type="checkbox"
              [checked]="selectedKeys().has(cap.key_ts)"
              (click)="$event.stopPropagation()"
              (change)="toggleSelect.emit(cap.key_ts)"
              [attr.aria-label]="'Select capture at ' + formatClock(cap.key_ts)"
              class="h-4 w-4 accent-[var(--vs-accent)] cursor-pointer shrink-0"
            />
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
                @if (isLocked(cap)) {
                  <vs-icon name="lock" [size]="12" class="text-[var(--vs-warn)]" vsTooltip="Locked against auto-eviction" />
                }
                @for (b of captureAnomalyBadges(cap); track b.label) {
                  <vs-tag [severity]="b.severity" [value]="b.label" [tooltip]="b.tooltip" />
                }
              </div>
              <div class="text-[11px] text-[var(--vs-muted)] mt-0.5">{{ Math.round(cap.duration_s) }}s</div>
            </div>
          </div>
        </cdk-virtual-scroll-viewport>
      }
    </div>
  `,
})
export class ArchiveCaptureListComponent {
  readonly captures = input<readonly ArchiveCaptureGroupDto[]>([]);
  readonly activeKeyTs = input<number | null>(null);
  readonly selectedKeys = input<ReadonlySet<number>>(new Set());

  readonly selected = output<number>();
  readonly toggleSelect = output<number>();
  readonly batchAction = output<ArchiveBatchAction>();
  readonly Math = Math;
  readonly captureAnomalyBadges = (cap: ArchiveCaptureGroupDto) => summarizeCaptureAnomalies(cap.anomalies);

  trackByCap = (_i: number, c: ArchiveCaptureGroupDto) => c.key_ts;

  isLocked(cap: ArchiveCaptureGroupDto): boolean {
    return Object.values(cap.slots).some((s) => s?.locked);
  }

  capThumb(cap: ArchiveCaptureGroupDto): string {
    const id = cap.slots.front?.id ?? Object.values(cap.slots)[0]?.id;
    return id ? `/api/archive/clip/${id}/thumb` : '';
  }

  formatClock(ts: number): string {
    return new Date(ts * 1000).toLocaleTimeString();
  }
}
