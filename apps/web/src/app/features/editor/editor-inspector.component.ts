import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import type {
  BlurBox,
  CollageLayoutId,
  EditorProjectDto,
  ExportPresetId,
  HudBurnInOptions,
  PipPosition,
  TimelineSegment,
} from '@viofosync/shared';

const LAYOUT_OPTS: Array<{ label: string; value: CollageLayoutId }> = [
  { label: 'Hero + Split', value: 'hero_split' },
  { label: 'Cinema', value: 'cinema_asymmetric' },
  { label: 'Quad + Map', value: 'quad_map' },
  { label: 'Dual PiP', value: 'dual_pip' },
  { label: '9:16 Stack', value: 'vertical_9_16' },
];

const PIP_CORNERS: Array<{ label: string; value: PipPosition }> = [
  { label: 'Top Right', value: 'top_right' },
  { label: 'Top Left', value: 'top_left' },
  { label: 'Bottom Right', value: 'bottom_right' },
  { label: 'Bottom Left', value: 'bottom_left' },
];

const PRESET_OPTS: Array<{ label: string; value: ExportPresetId }> = [
  { label: 'MP4 H.264', value: 'mp4_h264' },
  { label: '4K HEVC', value: 'mp4_hevc_4k' },
  { label: 'WebM AV1', value: 'webm_av1' },
  { label: 'Social <25MB', value: 'social_25mb' },
  { label: 'Social <50MB', value: 'social_50mb' },
  { label: 'Evidence ZIP', value: 'evidence_zip' },
];

const UNIT_OPTS: Array<{ label: string; value: 'km' | 'miles' }> = [
  { label: 'km/h', value: 'km' },
  { label: 'mph', value: 'miles' },
];

@Component({
  selector: 'vs-editor-inspector',
  imports: [FormsModule, ButtonModule, InputNumberModule, InputTextModule, SelectModule, ToggleSwitchModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col gap-3 p-2 text-xs overflow-y-auto h-full">
      <!-- Project persistence header -->
      <div class="vs-surface-alt rounded-lg p-2.5 flex flex-col gap-2">
        <div class="flex items-center gap-1.5">
          <p-select
            [ngModel]="selectedDay()"
            (ngModelChange)="daySelected.emit($event)"
            [options]="dayOptions()"
            placeholder="Day"
            class="flex-1 min-w-0"
          />
          <p-select
            [ngModel]="projectId()"
            (ngModelChange)="projectLoaded.emit($event)"
            [options]="savedProjects()"
            optionLabel="title"
            optionValue="id"
            placeholder="Load saved..."
            class="flex-1 min-w-0"
          />
        </div>
        <input
          pInputText
          [ngModel]="title()"
          (ngModelChange)="titleChange.emit($event)"
          placeholder="Project title"
          class="w-full"
        />
        <div class="flex flex-wrap items-center gap-1.5">
          <p-button label="Save" icon="pi pi-save" size="small" [loading]="saving()" (onClick)="saveRequested.emit()" />
          <p-button label="New" size="small" severity="secondary" (onClick)="newRequested.emit()" />
          @if (projectId()) {
            <p-button icon="pi pi-trash" size="small" severity="danger" ariaLabel="Delete project" (onClick)="deleteRequested.emit()" />
          }
          <p-button label="Export" icon="pi pi-upload" size="small" severity="success" class="ml-auto" (onClick)="exportRequested.emit()" />
        </div>
      </div>

      <!-- Active Segment -->
      @if (activeSegment(); as seg) {
        <div class="vs-surface-alt rounded-lg p-2.5 flex flex-col gap-2">
          <div class="font-semibold text-[11px] uppercase text-[var(--vs-muted)]">Active Segment</div>
          <div class="grid grid-cols-2 gap-2">
            <label class="flex flex-col gap-1">
              Layout
              <p-select [ngModel]="seg.layout" (ngModelChange)="patchSeg({ layout: $event })" [options]="layoutOpts" optionLabel="label" optionValue="value" />
            </label>
            <label class="flex flex-col gap-1">
              Main Camera
              <p-select [ngModel]="seg.mainChannel" (ngModelChange)="patchSeg({ mainChannel: $event })" [options]="channelOptions()" optionLabel="label" optionValue="value" />
            </label>
            <label class="flex flex-col gap-1">
              PiP Camera
              <p-select [ngModel]="seg.pipChannel ?? null" (ngModelChange)="patchSeg({ pipChannel: $event })" [options]="pipChannelOptions()" optionLabel="label" optionValue="value" />
            </label>
            <label class="flex flex-col gap-1">
              PiP Corner
              <p-select [ngModel]="seg.pipPosition ?? 'top_right'" (ngModelChange)="patchSeg({ pipPosition: $event })" [options]="pipCorners" optionLabel="label" optionValue="value" />
            </label>
            <label class="flex flex-col gap-1">
              PiP Scale
              <input type="range" min="0.18" max="0.42" step="0.02" [ngModel]="seg.pipScale ?? 0.26" (ngModelChange)="patchSeg({ pipScale: +$event })" />
            </label>
            <label class="flex flex-col gap-1">
              PiP Opacity
              <input type="range" min="0.3" max="1" step="0.05" [ngModel]="seg.pipOpacity ?? 1" (ngModelChange)="patchSeg({ pipOpacity: +$event })" />
            </label>
          </div>
          <div class="flex items-center justify-between pt-1">
            <label class="flex items-center gap-2">
              <p-toggleswitch [ngModel]="!!seg.muted" (ngModelChange)="patchSeg({ muted: $event })" />
              <span>Mute audio</span>
            </label>
            <div class="flex gap-1">
              <p-button label="Split" size="small" severity="secondary" (onClick)="splitRequested.emit()" />
              <p-button label="Merge Prev" size="small" severity="secondary" (onClick)="mergeRequested.emit(seg.id)" />
            </div>
          </div>
        </div>
      }

      <!-- Privacy Blur Boxes -->
      <div class="vs-surface-alt rounded-lg p-2.5 flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <span class="font-semibold text-[11px] uppercase text-[var(--vs-muted)]">Privacy Blur ({{ blurBoxes().length }})</span>
          <p-button label="Add Blur" icon="pi pi-plus" size="small" severity="secondary" (onClick)="addBlurRequested.emit()" />
        </div>
        @for (box of blurBoxes(); track box.id) {
          <div class="flex items-center gap-1.5 bg-[var(--vs-surface)] rounded p-1.5">
            <p-select [ngModel]="box.channel" (ngModelChange)="updateBlur(box, { channel: $event })" [options]="channelOptions()" optionLabel="label" optionValue="value" class="w-24" />
            <p-inputnumber [ngModel]="box.strength" (ngModelChange)="updateBlur(box, { strength: $event ?? 16 })" [min]="2" [max]="60" suffix="px" class="w-20" />
            <p-button icon="pi pi-times" size="small" severity="danger" ariaLabel="Remove blur" class="ml-auto" (onClick)="removeBlurRequested.emit(box.id)" />
          </div>
        }
      </div>

      <!-- HUD Burn-In & Export Preset -->
      <div class="vs-surface-alt rounded-lg p-2.5 flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <span class="font-semibold text-[11px] uppercase text-[var(--vs-muted)]">Telemetry HUD</span>
          <p-toggleswitch [ngModel]="hud().enabled" (ngModelChange)="patchHud({ enabled: $event })" />
        </div>
        <div class="grid grid-cols-2 gap-1.5">
          <label class="flex items-center gap-1.5"><p-toggleswitch [ngModel]="hud().showSpeed" (ngModelChange)="patchHud({ showSpeed: $event })" /> Speed</label>
          <label class="flex items-center gap-1.5"><p-toggleswitch [ngModel]="hud().showTimestamp" (ngModelChange)="patchHud({ showTimestamp: $event })" /> Time</label>
          <label class="flex items-center gap-1.5"><p-toggleswitch [ngModel]="hud().showCoords" (ngModelChange)="patchHud({ showCoords: $event })" /> Coords</label>
          <label class="flex items-center gap-1.5"><p-toggleswitch [ngModel]="hud().showMiniTrace" (ngModelChange)="patchHud({ showMiniTrace: $event })" /> Trace</label>
        </div>
        <div class="grid grid-cols-2 gap-2 pt-1">
          <p-select [ngModel]="hud().units" (ngModelChange)="patchHud({ units: $event })" [options]="unitOpts" optionLabel="label" optionValue="value" />
          <p-select [ngModel]="defaultPreset()" (ngModelChange)="presetChange.emit($event)" [options]="presetOpts" optionLabel="label" optionValue="value" />
        </div>
      </div>
    </div>
  `,
})
export class EditorInspectorComponent {
  readonly dayOptions = input<string[]>([]);
  readonly selectedDay = input<string | null>(null);
  readonly savedProjects = input<EditorProjectDto[]>([]);
  readonly projectId = input<number | null>(null);
  readonly title = input('');
  readonly saving = input(false);
  readonly activeSegment = input<TimelineSegment | null>(null);
  readonly channels = input<readonly string[]>(['front']);
  readonly blurBoxes = input<readonly BlurBox[]>([]);
  readonly hud = input.required<HudBurnInOptions>();
  readonly defaultPreset = input<ExportPresetId>('mp4_h264');

  readonly daySelected = output<string>();
  readonly projectLoaded = output<number>();
  readonly titleChange = output<string>();
  readonly saveRequested = output<void>();
  readonly newRequested = output<void>();
  readonly deleteRequested = output<void>();
  readonly exportRequested = output<void>();
  readonly segmentPatched = output<Partial<Omit<TimelineSegment, 'id' | 'startTs' | 'endTs'>>>();
  readonly splitRequested = output<void>();
  readonly mergeRequested = output<string>();
  readonly addBlurRequested = output<void>();
  readonly blurUpdated = output<BlurBox>();
  readonly removeBlurRequested = output<string>();
  readonly hudChanged = output<HudBurnInOptions>();
  readonly presetChange = output<ExportPresetId>();

  readonly layoutOpts = LAYOUT_OPTS;
  readonly pipCorners = PIP_CORNERS;
  readonly presetOpts = PRESET_OPTS;
  readonly unitOpts = UNIT_OPTS;

  channelOptions(): Array<{ label: string; value: string }> {
    return this.channels().map((c) => ({ label: c.toUpperCase(), value: c }));
  }

  pipChannelOptions(): Array<{ label: string; value: string | null }> {
    return [{ label: 'None', value: null }, ...this.channels().map((c) => ({ label: c.toUpperCase(), value: c }))];
  }

  patchSeg(patch: Partial<Omit<TimelineSegment, 'id' | 'startTs' | 'endTs'>>): void {
    this.segmentPatched.emit(patch);
  }

  updateBlur(box: BlurBox, patch: Partial<BlurBox>): void {
    this.blurUpdated.emit({ ...box, ...patch });
  }

  patchHud(patch: Partial<HudBurnInOptions>): void {
    this.hudChanged.emit({ ...this.hud(), ...patch });
  }
}
