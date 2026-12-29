import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { CollageLayoutId } from '@viofosync/shared';
import { VsButtonComponent, VsIconComponent, VsTagComponent, VsTooltipDirective, type VsIconName } from '../../shared/ui';

const LAYOUT_OPTIONS: ReadonlyArray<{ id: CollageLayoutId; label: string; icon: VsIconName; tip: string }> = [
  { id: 'hero_split', label: 'Hero + Split', icon: 'grid', tip: 'Primary camera across the top with secondary lenses split below' },
  { id: 'cinema_asymmetric', label: 'Cinema', icon: 'columns', tip: 'Primary camera 2/3 left with secondary lenses stacked on the right' },
  { id: 'quad_map', label: 'Quad + Map', icon: 'map', tip: '2x2 grid showing all lenses alongside the live journey map' },
  { id: 'dual_pip', label: 'Dual PiP', icon: 'pip', tip: 'Main camera fullscreen with other lenses floating as clickable PiP corner overlays' },
  { id: 'vertical_9_16', label: '9:16 Stack', icon: 'mobile', tip: 'Vertical stacked preview ideal for mobile or social sharing' },
];

@Component({
  selector: 'vs-collage-toolbar',
  imports: [RouterLink, VsButtonComponent, VsIconComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-1">
        @for (opt of layoutOptions; track opt.id) {
          <vs-button
            [label]="opt.label"
            [icon]="opt.icon"
            size="xs"
            [severity]="layout() === opt.id ? 'primary' : 'secondary'"
            [tooltip]="opt.tip"
            (clicked)="layoutChange.emit(opt.id)"
          />
        }
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        @if (hasProxy()) {
          <button
            type="button"
            class="cursor-pointer border-0 bg-transparent p-0"
            [vsTooltip]="activeTier() === 'proxy' ? 'Playing lightweight 540p proxy — click for 4K Original' : 'Playing 4K Original — click for 540p Proxy'"
            (click)="tierToggle.emit()"
          >
            <vs-tag
              [severity]="activeTier() === 'proxy' ? 'info' : 'success'"
              [value]="activeTier() === 'proxy' ? '540p Proxy' : '4K Original'"
            />
          </button>
        } @else {
          <vs-tag severity="success" value="4K Original" tooltip="Playing original full-resolution camera files" />
        }
        <vs-button
          [label]="loupeOn() ? 'Loupe On' : 'Loupe 4x'"
          icon="zoom-in"
          size="xs"
          [severity]="loupeOn() ? 'primary' : 'secondary'"
          tooltip="Toggle 2.5x/4x interactive license-plate magnifier on hover"
          (clicked)="loupeToggle.emit()"
        />
        <vs-button
          label="Snapshot"
          icon="camera"
          size="xs"
          severity="secondary"
          tooltip="Download a combined PNG evidence plate of the current frame"
          (clicked)="snapshot.emit()"
        />
        <vs-button
          [icon]="fullscreen() ? 'minimize' : 'maximize'"
          [label]="fullscreen() ? 'Exit' : 'Fullscreen'"
          size="xs"
          severity="secondary"
          tooltip="Toggle fullscreen player (F)"
          (clicked)="fullscreenToggle.emit()"
        />
        @if (primaryClipId(); as pid) {
          <vs-button
            label="Build Proxy"
            size="xs"
            severity="secondary"
            [loading]="buildingProxy()"
            tooltip="Generate a smooth 540p scrub proxy for faster seeking"
            (clicked)="buildProxy.emit(pid)"
          />
          <a
            routerLink="/editor"
            [queryParams]="{ day: day(), ts: captureKeyTs() }"
            vsTooltip="Open this capture in the Studio NLE timeline editor"
            class="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--vs-border)] text-[11px] hover:bg-[var(--vs-surface-alt)]"
          >
            <vs-icon name="sliders" [size]="12" />
            <span>Edit</span>
          </a>
          <a
            routerLink="/exports"
            [queryParams]="{ day: day(), ts: captureKeyTs() }"
            vsTooltip="Jump to Exports to render MP4, WebM, GIF, PNG, or Evidence ZIP"
            class="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--vs-border)] text-[11px] hover:bg-[var(--vs-surface-alt)]"
          >
            <vs-icon name="download" [size]="12" />
            <span>Export</span>
          </a>
        }
      </div>
    </div>
  `,
})
export class CollageToolbarComponent {
  readonly layout = input<CollageLayoutId>('hero_split');
  readonly activeTier = input<'proxy' | 'original'>('original');
  readonly hasProxy = input(false);
  readonly loupeOn = input(false);
  readonly fullscreen = input(false);
  readonly primaryClipId = input<number | null>(null);
  readonly buildingProxy = input(false);
  readonly day = input<string | null>(null);
  readonly captureKeyTs = input<number | null>(null);

  readonly layoutChange = output<CollageLayoutId>();
  readonly tierToggle = output<void>();
  readonly loupeToggle = output<void>();
  readonly snapshot = output<void>();
  readonly fullscreenToggle = output<void>();
  readonly buildProxy = output<number>();

  readonly layoutOptions = LAYOUT_OPTIONS;
}
