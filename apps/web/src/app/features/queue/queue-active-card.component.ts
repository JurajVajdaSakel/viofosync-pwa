import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { ItemProgressPayload, QueueItemDto, SyncStatusPayload } from '@viofosync/shared';
import { formatBytes, formatTime } from '../../core/format';
import { VsIconComponent, VsProgressComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';
import { buildItemBadges, cameraChannelLabel, dayKeyOfFilename, formatEta } from './queue-helpers';

@Component({
  selector: 'vs-queue-active-card',
  imports: [VsIconComponent, VsProgressComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (activeFilename(); as filename) {
      <section
        class="vs-card border-[var(--vs-accent)]/50 bg-[var(--vs-accent)]/5 p-3 flex flex-col gap-2"
        aria-label="Currently downloading clip"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <span class="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--vs-accent)] shrink-0">
              <vs-icon name="loader" [size]="13" [spin]="true" />
              <span>Now Downloading</span>
            </span>
            <span class="font-mono text-xs sm:text-sm font-medium truncate max-w-full" [vsTooltip]="filename">
              {{ filename }}
            </span>
            @for (badge of badges(); track badge.label) {
              <vs-tag [severity]="badge.severity" [value]="badge.label" />
            }
          </div>

          <div class="flex items-center gap-2 shrink-0">
            @if (dayKey(); as day) {
              <button
                type="button"
                (click)="jumpToDay.emit(day)"
                class="rounded-md border border-[var(--vs-border)] bg-[var(--vs-surface)] px-2 py-0.5 text-[11px] font-mono text-[var(--vs-muted)] hover:text-[var(--vs-accent)] hover:border-[var(--vs-accent)]/50 transition-colors cursor-pointer"
                vsTooltip="Filter queue to this day"
              >
                {{ day }}
              </button>
            }
            @if (recordedTime(); as recLabel) {
              <span class="text-[11px] text-[var(--vs-muted)] hidden sm:inline">{{ recLabel }}</span>
            }
            <button
              type="button"
              (click)="preview.emit(filename)"
              class="p-1.5 rounded-md border border-[var(--vs-border)] bg-[var(--vs-surface)] text-[var(--vs-muted)] hover:text-[var(--vs-fg)] hover:border-[var(--vs-accent)]/50 transition-colors cursor-pointer"
              [attr.aria-label]="'Preview ' + filename"
              vsTooltip="Fetch remote thumbnail preview from camera"
            >
              <vs-icon name="eye" [size]="14" />
            </button>
          </div>
        </div>

        <vs-progress [value]="pct()" />

        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs tabular-nums">
          <div class="flex items-center gap-3">
            <span class="font-semibold text-[var(--vs-accent)]">{{ pct() }}%</span>
            <span class="text-[var(--vs-muted)]">{{ bytesSummary() }}</span>
          </div>
          <span class="text-[var(--vs-muted)] font-mono">{{ telemetrySummary() }}</span>
        </div>
      </section>
    } @else if (sync().running) {
      <section
        class="vs-card px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 border-[var(--vs-accent)]/35 bg-[var(--vs-accent)]/5"
        aria-label="Sync worker activity"
      >
        <div class="flex items-center gap-2 min-w-0 text-xs">
          <vs-icon name="sync" [size]="14" [spin]="true" class="text-[var(--vs-accent)]" />
          <span class="font-medium truncate">{{ runningPhase() }}</span>
        </div>
        @if (linkTagLabel(); as linkLabel) {
          <vs-tag severity="info" [value]="linkLabel" />
        }
      </section>
    }
  `,
})
export class QueueActiveCardComponent {
  readonly sync = input.required<SyncStatusPayload>();
  readonly activeItem = input<QueueItemDto | null>(null);
  readonly progress = input<ItemProgressPayload | null>(null);
  readonly wsConnected = input(false);

  readonly preview = output<string>();
  readonly jumpToDay = output<string>();

  readonly activeFilename = computed(() => {
    const fromSync = this.sync().active_file;
    if (fromSync) return fromSync;
    const item = this.activeItem();
    if (item?.state === 'downloading' && (this.sync().running || !this.wsConnected())) {
      return item.filename;
    }
    return null;
  });

  readonly matchedActiveItem = computed(() => {
    const name = this.activeFilename();
    const item = this.activeItem();
    return name && item && item.filename === name ? item : null;
  });

  readonly badges = computed(() => {
    const matched = this.matchedActiveItem();
    if (matched) return buildItemBadges(matched, false);
    const ch = cameraChannelLabel(this.activeFilename());
    return ch ? [{ label: ch, severity: 'secondary' as const }] : [];
  });
  readonly dayKey = computed(() => dayKeyOfFilename(this.activeFilename()));
  readonly recordedTime = computed(() => {
    const recAt = this.matchedActiveItem()?.recorded_at;
    return recAt ? formatTime(recAt) : null;
  });

  readonly totalBytes = computed(() => {
    const progTotal = this.progress()?.total_bytes ?? 0;
    const itemSize = this.matchedActiveItem()?.remote_size ?? 0;
    return progTotal > 0 ? progTotal : itemSize;
  });

  readonly pct = computed(() => {
    const total = this.totalBytes();
    const done = this.progress()?.bytes_done ?? 0;
    if (total <= 0) return 0;
    return Math.min(100, Math.round((done / total) * 100));
  });

  readonly bytesSummary = computed(() => {
    const total = this.totalBytes();
    if (total <= 0) return 'Starting transfer...';
    const done = this.progress()?.bytes_done ?? 0;
    return `${formatBytes(done)} / ${formatBytes(total)}`;
  });

  readonly telemetrySummary = computed(() => {
    const parts: string[] = [];
    const bps = this.progress()?.speed_bps ?? 0;
    if (bps > 0) parts.push(`${formatBytes(bps)}/s`);
    const eta = formatEta(this.progress()?.eta_s);
    if (eta) parts.push(`ETA ${eta}`);
    return parts.join(' · ');
  });

  readonly runningPhase = computed(() => this.sync().phase || 'Scanning dashcam recordings...');
  readonly linkTagLabel = computed(() => {
    const src = this.sync().source;
    if (!src) return null;
    return src === 'primary' ? 'Primary Link' : 'Fallback Link';
  });
}
