import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type {
  CreateExportJobInput,
  DetectedEncodersDto,
  EditorProjectDto,
  ExportEncoderPref,
  ExportPresetId,
  ExportPresetSpecDto,
} from '@viofosync/shared';
import { VsButtonComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';

const ENCODER_PREFS: Array<{ label: string; value: ExportEncoderPref }> = [
  { label: 'Auto (HW preferred)', value: 'auto' },
  { label: 'Intel QSV', value: 'qsv' },
  { label: 'VAAPI', value: 'vaapi' },
  { label: 'NVIDIA NVENC', value: 'nvenc' },
  { label: 'Apple VideoToolbox', value: 'videotoolbox' },
  { label: 'Software (CPU)', value: 'software' },
];

@Component({
  selector: 'vs-export-preset-picker',
  imports: [FormsModule, VsButtonComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-4 flex flex-col gap-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <vs-button
            label="Saved Project"
            size="sm"
            [severity]="mode() === 'project' ? 'primary' : 'secondary'"
            tooltip="Export a saved Studio NLE timeline project"
            (clicked)="mode.set('project')"
          />
          <vs-button
            label="Archive Day"
            size="sm"
            [severity]="mode() === 'day' ? 'primary' : 'secondary'"
            tooltip="Export footage directly from an archived day"
            (clicked)="mode.set('day')"
          />
        </div>
        @if (encoders(); as enc) {
          <div class="flex items-center gap-1.5 text-xs">
            <span class="text-[var(--vs-muted)]">Detected:</span>
            <vs-tag severity="info" [value]="enc.preferred_h264" tooltip="Preferred H.264 encoder detected at startup" />
            <vs-tag severity="secondary" [value]="enc.preferred_hevc" tooltip="Preferred HEVC encoder detected at startup" />
          </div>
        }
      </div>

      <div class="grid md:grid-cols-3 gap-3 text-xs">
        @if (mode() === 'project') {
          <label class="flex flex-col gap-1">
            Editor Project
            <select
              [ngModel]="selectedProjectId()"
              (ngModelChange)="onProjectChange($event)"
              class="vs-select"
              vsTooltip="Choose which saved timeline project to export"
            >
              <option [ngValue]="null">Choose project</option>
              @for (p of projects(); track p.id) {
                <option [ngValue]="p.id">{{ p.title }}</option>
              }
            </select>
          </label>
        } @else {
          <label class="flex flex-col gap-1">
            Archive Day
            <select
              [ngModel]="selectedDay()"
              (ngModelChange)="selectedDay.set($event)"
              class="vs-select"
              vsTooltip="Choose which archived day to export"
            >
              @for (d of days(); track d) {
                <option [value]="d">{{ d }}</option>
              }
            </select>
          </label>
        }
        <label class="flex flex-col gap-1">
          Encoder Preference
          <select
            [ngModel]="encoderPref()"
            (ngModelChange)="encoderPref.set($event)"
            class="vs-select"
            vsTooltip="Hardware encoder preference (falls back to software if unavailable)"
          >
            @for (ep of encoderPrefs; track ep.value) {
              <option [value]="ep.value">{{ ep.label }}</option>
            }
          </select>
        </label>
        <label class="flex flex-col gap-1">
          Output Title (optional)
          <input
            type="text"
            [ngModel]="title()"
            (ngModelChange)="title.set($event)"
            placeholder="e.g. Intersection clip"
            class="vs-input"
            vsTooltip="Optional label shown in the Exports list and share page"
          />
        </label>
      </div>

      <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
        @for (p of presets(); track p.id) {
          <button
            type="button"
            (click)="selectedPreset.set(p.id)"
            [vsTooltip]="p.description"
            class="text-left rounded-lg p-3 border cursor-pointer flex flex-col gap-1"
            [class]="selectedPreset() === p.id ? 'vs-surface-alt border-[var(--vs-accent)]' : 'border-[var(--vs-border)] hover:bg-[var(--vs-surface-alt)]/60'"
          >
            <div class="flex items-center justify-between text-xs font-semibold">
              <span>{{ p.label }}</span>
              <vs-tag severity="secondary" [value]="'.' + p.ext" />
            </div>
            <span class="text-[11px] text-[var(--vs-muted)]">{{ p.description }}</span>
          </button>
        }
      </div>

      <div class="flex justify-end">
        <vs-button
          label="Start Export"
          icon="play"
          size="md"
          [loading]="submitting()"
          tooltip="Queue this export job for background FFmpeg rendering"
          (clicked)="submit()"
        />
      </div>
    </div>
  `,
})
export class ExportPresetPickerComponent {
  readonly presets = input<ExportPresetSpecDto[]>([]);
  readonly encoders = input<DetectedEncodersDto | null>(null);
  readonly projects = input<EditorProjectDto[]>([]);
  readonly days = input<string[]>([]);
  readonly submitting = input(false);
  readonly initialProjectId = input<number | null>(null);
  readonly initialDay = input<string | null>(null);
  readonly initialTs = input<number | null>(null);

  readonly exportSubmitted = output<CreateExportJobInput>();

  readonly encoderPrefs = ENCODER_PREFS;
  readonly mode = signal<'project' | 'day'>('day');
  readonly selectedProjectId = signal<number | null>(null);
  readonly selectedDay = signal<string | null>(null);
  readonly selectedPreset = signal<ExportPresetId>('mp4_h264');
  readonly encoderPref = signal<ExportEncoderPref>('auto');
  readonly title = signal('');

  onProjectChange(val: number | string | null): void {
    this.selectedProjectId.set(val === null || val === '' ? null : Number(val));
  }

  applyInitial(src: { mode: 'project' | 'day'; projectId: number | null; day: string | null }): void {
    this.mode.set(src.mode);
    if (src.projectId) this.selectedProjectId.set(src.projectId);
    if (src.day) this.selectedDay.set(src.day);
  }

  submit(): void {
    const title = this.title().trim() || undefined;
    const base: CreateExportJobInput = {
      preset: this.selectedPreset(),
      encoder_pref: this.encoderPref(),
      title,
    };
    const pid = this.selectedProjectId() ?? this.initialProjectId();
    if (this.mode() === 'project' && pid) {
      this.exportSubmitted.emit({ ...base, project_id: pid });
      return;
    }
    const day = this.selectedDay() ?? this.initialDay() ?? this.days()[0];
    if (!day) return;
    const ts = this.initialTs();
    this.exportSubmitted.emit({
      ...base,
      day,
      ...(ts ? { in_ts: ts, out_ts: ts + 60 } : {}),
    });
  }
}
