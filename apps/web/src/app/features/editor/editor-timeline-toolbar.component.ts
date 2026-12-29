import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { ButtonModule } from 'primeng/button';

@Component({
  selector: 'vs-editor-timeline-toolbar',
  imports: [ButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
      <div class="flex items-center gap-1.5">
        <p-button [icon]="playing() ? 'pi pi-pause' : 'pi pi-play'" size="small" (onClick)="togglePlay.emit()" />
        <p-button icon="pi pi-step-backward" size="small" severity="secondary" (onClick)="stepFrame.emit(-1)" />
        <p-button icon="pi pi-step-forward" size="small" severity="secondary" (onClick)="stepFrame.emit(1)" />
        <p-button label="Split (S)" icon="pi pi-scissors" size="small" severity="secondary" (onClick)="splitRequested.emit()" />
        <span class="font-mono text-[var(--vs-muted)] ml-1">
          {{ formatTime(playheadTs()) }} · In {{ formatTime(inTs()) }} → Out {{ formatTime(outTs()) }}
        </span>
      </div>
      <div class="flex items-center gap-1.5">
        <p-button icon="pi pi-search-minus" size="small" severity="secondary" (onClick)="zoomDelta.emit(-1)" />
        <span class="font-mono w-9 text-center">{{ zoom() }}x</span>
        <p-button icon="pi pi-search-plus" size="small" severity="secondary" (onClick)="zoomDelta.emit(1)" />
        <p-button icon="pi pi-question-circle" size="small" severity="secondary" ariaLabel="Shortcuts" (onClick)="helpRequested.emit()" />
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

  readonly togglePlay = output<void>();
  readonly stepFrame = output<-1 | 1>();
  readonly splitRequested = output<void>();
  readonly zoomDelta = output<number>();
  readonly helpRequested = output<void>();

  formatTime(ts: number): string {
    return ts > 0 ? new Date(ts * 1000).toLocaleTimeString() : '--:--:--';
  }
}
