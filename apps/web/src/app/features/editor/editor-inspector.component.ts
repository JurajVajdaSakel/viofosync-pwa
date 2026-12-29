import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type {
  ArchiveJourneyDto,
  ArchiveStopDto,
  BlurBox,
  ClipAnomalyDto,
  CollageLayoutId,
  EditorProjectDto,
  ExportPresetId,
  HudBurnInOptions,
  PipPosition,
  TimelineSegment,
} from '@viofosync/shared';
import { JourneyMapComponent } from '../archive/journey-map.component';
import { VsButtonComponent, VsToggleComponent, VsTooltipDirective } from '../../shared/ui';

type InspectorTab = 'segment' | 'effects' | 'map';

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

@Component({
  selector: 'vs-editor-inspector',
  imports: [FormsModule, JourneyMapComponent, VsButtonComponent, VsToggleComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col h-full min-h-0 text-xs">
      <!-- Fixed project bar (always visible) -->
      <div class="p-2.5 border-b border-[var(--vs-border)] vs-surface-alt flex flex-col gap-2 shrink-0">
        <div class="flex items-center gap-1.5">
          <select
            [ngModel]="selectedDay()"
            (ngModelChange)="daySelected.emit($event)"
            class="vs-select flex-1"
            vsTooltip="Switch archived day loaded into the editor"
            aria-label="Select day"
          >
            @for (d of dayOptions(); track d) {
              <option [value]="d">{{ d }}</option>
            }
          </select>
          <select
            [ngModel]="projectId()"
            (ngModelChange)="onProjectChange($event)"
            class="vs-select flex-1"
            vsTooltip="Load a previously saved edit project"
            aria-label="Load saved project"
          >
            <option [ngValue]="null">Saved edits...</option>
            @for (p of savedProjects(); track p.id) {
              <option [ngValue]="p.id">{{ p.title }}</option>
            }
          </select>
        </div>
        <input
          type="text"
          [ngModel]="title()"
          (ngModelChange)="titleChange.emit($event)"
          placeholder="Project title"
          vsTooltip="Name your timeline project before saving or exporting"
          class="vs-input w-full"
        />
        <div class="flex flex-wrap items-center gap-1.5">
          <vs-button label="Save" icon="save" size="xs" [loading]="saving()" tooltip="Save project AST to database" (clicked)="saveRequested.emit()" />
          <vs-button label="New" size="xs" severity="secondary" tooltip="Reset timeline to a fresh edit" (clicked)="newRequested.emit()" />
          @if (projectId()) {
            <vs-button icon="trash" size="xs" severity="danger" tooltip="Delete saved project" ariaLabel="Delete project" (clicked)="deleteRequested.emit()" />
          }
          <vs-button label="Export" icon="upload" size="xs" severity="success" class="ml-auto" tooltip="Save and open this edit in Exports" (clicked)="exportRequested.emit()" />
        </div>
      </div>

      <!-- Inspector Tabs -->
      <div class="flex items-center border-b border-[var(--vs-border)] px-2 pt-1.5 gap-1 shrink-0">
        @for (t of tabs; track t.id) {
          <button
            type="button"
            (click)="activeTab.set(t.id)"
            [vsTooltip]="t.tip"
            class="px-2.5 py-1.5 text-[11px] font-medium rounded-t-md border-b-2 cursor-pointer"
            [class]="activeTab() === t.id ? 'border-[var(--vs-accent)] text-[var(--vs-fg)]' : 'border-transparent text-[var(--vs-muted)] hover:text-[var(--vs-fg)]'"
          >
            {{ t.label }}
          </button>
        }
      </div>

      <!-- Scrollable Tab Body -->
      <div class="flex-1 min-h-0 overflow-y-auto p-2.5 flex flex-col gap-2.5">
        @if (activeTab() === 'segment') {
          @if (activeSegment(); as seg) {
            <div class="vs-surface-alt rounded-lg p-2.5 flex flex-col gap-2">
              <div class="font-semibold text-[11px] uppercase text-[var(--vs-muted)]">Active Segment</div>
              <div class="grid grid-cols-2 gap-2">
                <label class="flex flex-col gap-1" vsTooltip="Collage/PiP layout for this segment">
                  Layout
                  <select [ngModel]="seg.layout" (ngModelChange)="patchSeg({ layout: $event })" class="vs-select">
                    @for (o of layoutOpts; track o.value) {
                      <option [value]="o.value">{{ o.label }}</option>
                    }
                  </select>
                </label>
                <label class="flex flex-col gap-1" vsTooltip="Primary camera shown in the Hero slot">
                  Main Camera
                  <select [ngModel]="seg.mainChannel" (ngModelChange)="patchSeg({ mainChannel: $event })" class="vs-select">
                    @for (c of channels(); track c) {
                      <option [value]="c">{{ c.toUpperCase() }}</option>
                    }
                  </select>
                </label>
                <label class="flex flex-col gap-1" vsTooltip="Secondary lens used inside the PiP inset">
                  PiP Camera
                  <select [ngModel]="seg.pipChannel ?? ''" (ngModelChange)="patchSeg({ pipChannel: $event || null })" class="vs-select">
                    <option value="">None</option>
                    @for (c of channels(); track c) {
                      <option [value]="c">{{ c.toUpperCase() }}</option>
                    }
                  </select>
                </label>
                <label class="flex flex-col gap-1" vsTooltip="Corner placement for Dual PiP inset">
                  PiP Corner
                  <select [ngModel]="seg.pipPosition ?? 'top_right'" (ngModelChange)="patchSeg({ pipPosition: $event })" class="vs-select">
                    @for (o of pipCorners; track o.value) {
                      <option [value]="o.value">{{ o.label }}</option>
                    }
                  </select>
                </label>
                <label class="flex flex-col gap-1" vsTooltip="Size of PiP overlay relative to main frame">
                  PiP Scale
                  <input type="range" min="0.18" max="0.42" step="0.02" [ngModel]="seg.pipScale ?? 0.26" (ngModelChange)="patchSeg({ pipScale: +$event })" />
                </label>
                <label class="flex flex-col gap-1" vsTooltip="Transparency of PiP overlay">
                  PiP Opacity
                  <input type="range" min="0.3" max="1" step="0.05" [ngModel]="seg.pipOpacity ?? 1" (ngModelChange)="patchSeg({ pipOpacity: +$event })" />
                </label>
              </div>
              <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label class="flex items-center gap-2">
                  <vs-toggle [checked]="!!seg.muted" (checkedChange)="patchSeg({ muted: $event })" tooltip="Mute audio during this segment (M)" ariaLabel="Mute audio" />
                  <span>Mute</span>
                </label>
                <div class="flex gap-1">
                  <vs-button label="Split" icon="scissors" size="xs" severity="secondary" tooltip="Split active segment at playhead (S)" (clicked)="splitRequested.emit()" />
                  <vs-button label="Merge Prev" size="xs" severity="secondary" tooltip="Merge this segment into the previous segment" (clicked)="mergeRequested.emit(seg.id)" />
                </div>
              </div>
            </div>
          } @else {
            <div class="text-[var(--vs-muted)] text-center py-6">Select a day or segment to edit.</div>
          }
        } @else if (activeTab() === 'effects') {
          <div class="vs-surface-alt rounded-lg p-2.5 flex flex-col gap-2">
            <div class="flex items-center justify-between">
              <span class="font-semibold text-[11px] uppercase text-[var(--vs-muted)]">Privacy Blur ({{ blurBoxes().length }})</span>
              <vs-button label="Add Blur" icon="plus" size="xs" severity="secondary" tooltip="Add a draggable blur box to redact plates or faces (B)" (clicked)="addBlurRequested.emit()" />
            </div>
            @for (box of blurBoxes(); track box.id) {
              <div class="flex items-center gap-1.5 bg-[var(--vs-surface)] rounded p-1.5">
                <select [ngModel]="box.channel" (ngModelChange)="updateBlur(box, { channel: $event })" class="vs-select w-24">
                  @for (c of channels(); track c) {
                    <option [value]="c">{{ c.toUpperCase() }}</option>
                  }
                </select>
                <input type="number" min="2" max="60" [ngModel]="box.strength" (ngModelChange)="updateBlur(box, { strength: +($event || 16) })" class="vs-input w-20" vsTooltip="Blur radius in pixels" />
                <vs-button icon="close" size="xs" severity="danger" tooltip="Remove blur box" ariaLabel="Remove blur" class="ml-auto" (clicked)="removeBlurRequested.emit(box.id)" />
              </div>
            }
          </div>

          <div class="vs-surface-alt rounded-lg p-2.5 flex flex-col gap-2">
            <div class="flex items-center justify-between">
              <span class="font-semibold text-[11px] uppercase text-[var(--vs-muted)]">Telemetry HUD</span>
              <vs-toggle [checked]="hud().enabled" (checkedChange)="patchHud({ enabled: $event })" tooltip="Burn speed, timestamp, coordinates, and route trace into exports" ariaLabel="Enable HUD" />
            </div>
            <div class="grid grid-cols-2 gap-1.5">
              <label class="flex items-center gap-1.5"><vs-toggle [checked]="hud().showSpeed" (checkedChange)="patchHud({ showSpeed: $event })" ariaLabel="Show speed" /> Speed</label>
              <label class="flex items-center gap-1.5"><vs-toggle [checked]="hud().showTimestamp" (checkedChange)="patchHud({ showTimestamp: $event })" ariaLabel="Show timestamp" /> Time</label>
              <label class="flex items-center gap-1.5"><vs-toggle [checked]="hud().showCoords" (checkedChange)="patchHud({ showCoords: $event })" ariaLabel="Show coordinates" /> Coords</label>
              <label class="flex items-center gap-1.5"><vs-toggle [checked]="hud().showMiniTrace" (checkedChange)="patchHud({ showMiniTrace: $event })" ariaLabel="Show mini trace" /> Trace</label>
            </div>
            <div class="grid grid-cols-2 gap-2 pt-1">
              <select [ngModel]="hud().units" (ngModelChange)="patchHud({ units: $event })" class="vs-select" vsTooltip="Speed units shown on HUD">
                <option value="km">km/h</option>
                <option value="miles">mph</option>
              </select>
              <select [ngModel]="defaultPreset()" (ngModelChange)="presetChange.emit($event)" class="vs-select" vsTooltip="Default export preset for this project">
                @for (p of presetOpts; track p.value) {
                  <option [value]="p.value">{{ p.label }}</option>
                }
              </select>
            </div>
          </div>
        } @else {
          <div class="flex-1 min-h-[260px]">
            <vs-journey-map
              [journeys]="journeys()"
              [stops]="stops()"
              [anomalies]="anomalies()"
              [currentTs]="playheadTs()"
              (seekTimestamp)="seekRequested.emit($event)"
            />
          </div>
        }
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
  readonly journeys = input<readonly ArchiveJourneyDto[]>([]);
  readonly stops = input<readonly ArchiveStopDto[]>([]);
  readonly anomalies = input<readonly ClipAnomalyDto[]>([]);
  readonly playheadTs = input<number | null>(null);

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
  readonly seekRequested = output<number>();

  readonly activeTab = signal<InspectorTab>('segment');
  readonly tabs: ReadonlyArray<{ id: InspectorTab; label: string; tip: string }> = [
    { id: 'segment', label: 'Segment', tip: 'Layout, camera angle, PiP, and audio settings' },
    { id: 'effects', label: 'Blur & HUD', tip: 'Privacy redaction boxes, HUD burn-in, and preset' },
    { id: 'map', label: 'Map', tip: 'Interactive journey map synced with playhead' },
  ];

  readonly layoutOpts = LAYOUT_OPTS;
  readonly pipCorners = PIP_CORNERS;
  readonly presetOpts = PRESET_OPTS;

  onProjectChange(val: number | string | null): void {
    const id = val === null || val === '' ? null : Number(val);
    if (id !== null && Number.isFinite(id)) this.projectLoaded.emit(id);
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
