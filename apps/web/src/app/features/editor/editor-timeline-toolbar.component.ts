import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { VsButtonComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-editor-timeline-toolbar',
  imports: [FormsModule, VsButtonComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
      <div class="flex flex-wrap items-center gap-1.5">
        <vs-button
          [icon]="playing() ? 'pause' : 'play'"
          size="xs"
          [tooltip]="playing() ? 'Pause preview (Space)' : 'Play preview (Space)'"
          [ariaLabel]="playing() ? 'Pause' : 'Play'"
          (clicked)="togglePlay.emit()"
        />
        <vs-button icon="step-back" size="xs" severity="secondary" tooltip="Step backward 1 frame" ariaLabel="Step back" (clicked)="stepFrame.emit(-1)" />
        <vs-button icon="step-forward" size="xs" severity="secondary" tooltip="Step forward 1 frame" ariaLabel="Step forward" (clicked)="stepFrame.emit(1)" />
        <vs-button label="Split (S)" icon="scissors" size="xs" severity="secondary" tooltip="Split active segment at playhead (S)" (clicked)="splitRequested.emit()" />
        <select
          class="vs-select py-0.5 text-[11px] h-6"
          aria-label="Playback speed"
          vsTooltip="Playback speed (J slower · K pause · L faster)"
          [ngModel]="rate()"
          (ngModelChange)="rateChange.emit(Number($event))"
        >
          @for (opt of speedOptions; track opt) {
            <option [ngValue]="opt">{{ opt }}&times;</option>
          }
        </select>
        <span class="font-mono text-[var(--vs-muted)] ml-1">
          {{ formatTime(playheadTs()) }} · In {{ formatTime(inTs()) }} → Out {{ formatTime(outTs()) }}
        </span>
      </div>
      <div class="flex items-center gap-1.5">
        <vs-button icon="zoom-out" size="xs" severity="secondary" tooltip="Zoom out timeline" ariaLabel="Zoom out" (clicked)="zoomDelta.emit(-1)" />
        <span class="font-mono w-8 text-center">{{ zoom() }}x</span>
        <vs-button icon="zoom-in" size="xs" severity="secondary" tooltip="Zoom in timeline (Ctrl/Alt + wheel)" ariaLabel="Zoom in" (clicked)="zoomDelta.emit(1)" />
        <vs-button icon="help" size="xs" severity="secondary" tooltip="Show keyboard shortcuts (?)" ariaLabel="Shortcuts" (clicked)="helpRequested.emit()" />
      </div>
    </div>
  `,
})
export class EditorTimelineToolbarComponent {
  readonly playing = input(false);
  readonly playheadTs = input(0);
  readonly inTs = input(0);
  readonly outTs = input(0);
  readonly zoom = input(1);
  readonly rate = input(1);

  readonly togglePlay = output<void>();
  readonly stepFrame = output<-1 | 1>();
  readonly splitRequested = output<void>();
  readonly zoomDelta = output<number>();
  readonly rateChange = output<number>();
  readonly helpRequested = output<void>();

  readonly speedOptions = [0.5, 1, 1.5, 2] as const;
  readonly Number = Number;

  formatTime(ts: number): string {
    return ts > 0 ? new Date(ts * 1000).toLocaleTimeString() : '--:--:--';
  }
}
