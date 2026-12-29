import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ArchiveJourneyDto, HudBurnInOptions } from '@viofosync/shared';
import { interpolateTelemetryAt } from './editor-telemetry';

@Component({
  selector: 'vs-editor-hud-overlay',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (hud().enabled && snapshot(); as snap) {
      <div class="pointer-events-none absolute bottom-3 left-3 flex items-center gap-3 rounded-lg bg-black/65 px-3 py-1.5 text-white backdrop-blur-sm border border-white/15">
        <div class="flex flex-col leading-tight">
          @if (hud().showSpeed) {
            <span class="font-mono text-base font-semibold tracking-tight">{{ snap.speedLabel }}</span>
          }
          @if (hud().showTimestamp) {
            <span class="font-mono text-[10px] text-white/80">{{ snap.timeLabel }}</span>
          }
          @if (hud().showCoords) {
            <span class="font-mono text-[10px] text-white/70">{{ snap.coordsLabel }}</span>
          }
        </div>
        @if (hud().showMiniTrace && snap.tracePointsSvg) {
          <svg viewBox="0 0 80 40" class="w-20 h-10 shrink-0" aria-hidden="true">
            <polyline
              [attr.points]="snap.tracePointsSvg"
              fill="none"
              stroke="#38bdf8"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        }
      </div>
    }
  `,
})
export class EditorHudOverlayComponent {
  readonly hud = input.required<HudBurnInOptions>();
  readonly journeys = input<readonly ArchiveJourneyDto[]>([]);
  readonly playheadTs = input(0);

  readonly snapshot = computed(() =>
    interpolateTelemetryAt(this.journeys(), this.playheadTs(), this.hud().units),
  );
}
