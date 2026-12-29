import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { TagModule } from 'primeng/tag';
import type { CollageLayoutId } from '@viofosync/shared';

const LAYOUT_OPTIONS: ReadonlyArray<{ id: CollageLayoutId; label: string; icon: string }> = [
  { id: 'hero_split', label: 'Hero + Split', icon: 'pi pi-th-large' },
  { id: 'cinema_asymmetric', label: 'Cinema', icon: 'pi pi-table' },
  { id: 'quad_map', label: 'Quad + Map', icon: 'pi pi-map' },
  { id: 'dual_pip', label: 'Dual PiP', icon: 'pi pi-clone' },
  { id: 'vertical_9_16', label: '9:16 Stack', icon: 'pi pi-mobile' },
];

@Component({
  selector: 'vs-collage-toolbar',
  imports: [RouterLink, ButtonModule, TagModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-1">
        @for (opt of layoutOptions; track opt.id) {
          <p-button
            [label]="opt.label"
            [icon]="opt.icon"
            size="small"
            [severity]="layout() === opt.id ? 'primary' : 'secondary'"
            (onClick)="layoutChange.emit(opt.id)"
          />
        }
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        @if (hasProxy()) {
          <button
            type="button"
            class="cursor-pointer border-0 bg-transparent p-0"
            [title]="activeTier() === 'proxy' ? 'Switch to 4K Original' : 'Switch to 540p Proxy'"
            (click)="tierToggle.emit()"
          >
            <p-tag
              [severity]="activeTier() === 'proxy' ? 'info' : 'success'"
              [value]="activeTier() === 'proxy' ? '540p Proxy' : '4K Original'"
            />
          </button>
        } @else {
          <p-tag severity="success" value="4K Original" />
        }
        <p-button
          [label]="loupeOn() ? 'Loupe On' : 'Loupe 4x'"
          icon="pi pi-search-plus"
          size="small"
          [severity]="loupeOn() ? 'primary' : 'secondary'"
          (onClick)="loupeToggle.emit()"
        />
        <p-button label="Snapshot" icon="pi pi-camera" size="small" severity="secondary" (onClick)="snapshot.emit()" />
        @if (primaryClipId(); as pid) {
          <p-button
            label="Build Proxy"
            size="small"
            severity="secondary"
            [loading]="buildingProxy()"
            (onClick)="buildProxy.emit(pid)"
          />
          <a
            routerLink="/editor"
            [queryParams]="{ day: day(), ts: captureKeyTs() }"
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--vs-border)] text-xs hover:bg-[var(--vs-surface-alt)]"
          >
            <i class="pi pi-sliders-h"></i>
            <span>Edit</span>
          </a>
          <a
            routerLink="/exports"
            [queryParams]="{ day: day(), ts: captureKeyTs() }"
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--vs-border)] text-xs hover:bg-[var(--vs-surface-alt)]"
          >
            <i class="pi pi-download"></i>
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
  readonly primaryClipId = input<number | null>(null);
  readonly buildingProxy = input(false);
  readonly day = input<string | null>(null);
  readonly captureKeyTs = input<number | null>(null);

  readonly layoutChange = output<CollageLayoutId>();
  readonly tierToggle = output<void>();
  readonly loupeToggle = output<void>();
  readonly snapshot = output<void>();
  readonly buildProxy = output<number>();

  readonly layoutOptions = LAYOUT_OPTIONS;
}
