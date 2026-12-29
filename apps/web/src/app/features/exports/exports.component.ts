import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  ViewChild,
  effect,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import type {
  CreateExportJobInput,
  DetectedEncodersDto,
  EditorProjectDto,
  ExportJobDto,
  ExportPresetSpecDto,
} from '@viofosync/shared';
import { WsProgressService } from '../../core/ws-progress.service';
import { ExportJobRowComponent } from './export-job-row.component';
import { ExportPresetPickerComponent } from './export-preset-picker.component';
import { ExportsApiService } from './exports-api.service';
import { resolveInitialExportSource } from './exports-helpers';

@Component({
  selector: 'vs-exports',
  imports: [ExportPresetPickerComponent, ExportJobRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-6xl mx-auto flex flex-col gap-4">
      <h1 class="text-xl font-semibold">Multi-Format Exports &amp; Evidence Bundles</h1>

      <vs-export-preset-picker
        [presets]="presets()"
        [encoders]="encoders()"
        [projects]="projects()"
        [days]="days()"
        [submitting]="submitting()"
        [initialProjectId]="initSource.projectId"
        [initialDay]="initSource.day"
        [initialTs]="initSource.ts"
        (exportSubmitted)="createJob($event)"
      />

      <div class="flex flex-col gap-2">
        <div class="text-xs font-semibold uppercase text-[var(--vs-muted)]">Export Queue ({{ jobs().length }})</div>
        @for (job of jobs(); track job.id) {
          <vs-export-job-row
            [job]="job"
            (pause)="pause($event)"
            (resume)="resume($event)"
            (cancel)="cancel($event)"
            (remove)="remove($event)"
          />
        } @empty {
          <div class="vs-card p-6 text-center text-xs text-[var(--vs-muted)]">
            No export jobs yet. Pick a preset above to render a clip, loop, PNG plate, or evidence ZIP.
          </div>
        }
      </div>
    </div>
  `,
})
export class ExportsComponent implements OnInit {
  private readonly api = inject(ExportsApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly ws = inject(WsProgressService);

  @ViewChild(ExportPresetPickerComponent) private picker?: ExportPresetPickerComponent;

  readonly presets = signal<ExportPresetSpecDto[]>([]);
  readonly encoders = signal<DetectedEncodersDto | null>(null);
  readonly projects = signal<EditorProjectDto[]>([]);
  readonly days = signal<string[]>([]);
  readonly jobs = signal<ExportJobDto[]>([]);
  readonly submitting = signal(false);

  initSource = resolveInitialExportSource(null, null, null);

  constructor() {
    effect(() => {
      const v = this.ws.exportVersion();
      if (v > 0) void this.refreshJobs();
    });
  }

  async ngOnInit(): Promise<void> {
    const qp = this.route.snapshot.queryParamMap;
    this.initSource = resolveInitialExportSource(qp.get('projectId'), qp.get('day'), qp.get('ts'));
    const [meta, projects, days, jobs] = await Promise.all([
      this.api.getPresets(),
      this.api.listProjects(),
      this.api.listDays(),
      this.api.listJobs(),
    ]);
    this.presets.set(meta.presets);
    this.encoders.set(meta.encoders);
    this.projects.set(projects);
    this.days.set(days);
    this.jobs.set(jobs);
    this.picker?.applyInitial({
      mode: this.initSource.mode,
      projectId: this.initSource.projectId,
      day: this.initSource.day ?? days[0] ?? null,
    });
  }

  async refreshJobs(): Promise<void> {
    this.jobs.set(await this.api.listJobs());
  }

  async createJob(payload: CreateExportJobInput): Promise<void> {
    this.submitting.set(true);
    try {
      await this.api.createJob(payload);
      await this.refreshJobs();
    } finally {
      this.submitting.set(false);
    }
  }

  async pause(id: number): Promise<void> {
    await this.api.pauseJob(id);
    await this.refreshJobs();
  }

  async resume(id: number): Promise<void> {
    await this.api.resumeJob(id);
    await this.refreshJobs();
  }

  async cancel(id: number): Promise<void> {
    await this.api.cancelJob(id);
    await this.refreshJobs();
  }

  async remove(id: number): Promise<void> {
    await this.api.deleteJob(id);
    await this.refreshJobs();
  }
}
