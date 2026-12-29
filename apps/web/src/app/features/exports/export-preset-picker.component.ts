import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import type {
  CreateExportJobInput,
  DetectedEncodersDto,
  EditorProjectDto,
  ExportEncoderPref,
  ExportPresetId,
  ExportPresetSpecDto,
} from '@viofosync/shared';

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
  imports: [FormsModule, ButtonModule, InputTextModule, SelectModule, TagModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-4 flex flex-col gap-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <p-button
            label="Saved Project"
            size="small"
            [severity]="mode() === 'project' ? 'primary' : 'secondary'"
            (onClick)="mode.set('project')"
          />
          <p-button
            label="Archive Day"
            size="small"
            [severity]="mode() === 'day' ? 'primary' : 'secondary'"
            (onClick)="mode.set('day')"
          />
        </div>
        @if (encoders(); as enc) {
          <div class="flex items-center gap-1.5 text-xs">
            <span class="text-[var(--vs-muted)]">Detected:</span>
            <p-tag severity="info" [value]="enc.preferred_h264" />
            <p-tag severity="secondary" [value]="enc.preferred_hevc" />
          </div>
        }
      </div>

      <div class="grid md:grid-cols-3 gap-3 text-xs">
        @if (mode() === 'project') {
          <label class="flex flex-col gap-1">
            Editor Project
            <p-select
              [ngModel]="selectedProjectId()"
              (ngModelChange)="selectedProjectId.set($event)"
              [options]="projects()"
              optionLabel="title"
              optionValue="id"
              placeholder="Choose project"
            />
          </label>
        } @else {
          <label class="flex flex-col gap-1">
            Archive Day
            <p-select
              [ngModel]="selectedDay()"
              (ngModelChange)="selectedDay.set($event)"
              [options]="days()"
              placeholder="Choose day"
            />
          </label>
        }
        <label class="flex flex-col gap-1">
          Encoder Preference
          <p-select
            [ngModel]="encoderPref()"
            (ngModelChange)="encoderPref.set($event)"
            [options]="encoderPrefs"
            optionLabel="label"
            optionValue="value"
          />
        </label>
        <label class="flex flex-col gap-1">
          Output Title (optional)
          <input pInputText [ngModel]="title()" (ngModelChange)="title.set($event)" placeholder="e.g. Intersection clip" />
        </label>
      </div>

      <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
        @for (p of presets(); track p.id) {
          <button
            type="button"
            (click)="selectedPreset.set(p.id)"
            class="text-left rounded-lg p-3 border cursor-pointer flex flex-col gap-1"
            [class]="selectedPreset() === p.id ? 'vs-surface-alt border-[var(--vs-accent)]' : 'border-[var(--vs-border)] hover:bg-[var(--vs-surface-alt)]/60'"
          >
            <div class="flex items-center justify-between text-xs font-semibold">
              <span>{{ p.label }}</span>
              <p-tag severity="secondary" [value]="'.' + p.ext" />
            </div>
            <span class="text-[11px] text-[var(--vs-muted)]">{{ p.description }}</span>
          </button>
        }
      </div>

      <div class="flex justify-end">
        <p-button
          label="Start Export"
          icon="pi pi-play"
          [loading]="submitting()"
          (onClick)="submit()"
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
