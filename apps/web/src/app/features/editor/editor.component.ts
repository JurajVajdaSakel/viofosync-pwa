import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  OnInit,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { DialogModule } from 'primeng/dialog';
import { SplitterModule } from 'primeng/splitter';
import {
  COLLAGE_LAYOUT_IDS,
  clampTrimBounds,
  createDefaultProjectAst,
  findActiveSegmentAt,
  mergeSegmentWithPrevious,
  moveSegmentBoundary,
  splitSegmentAt,
  updateSegmentPatch,
  type ArchiveDayDetailDto,
  type BlurBox,
  type EditorProjectAst,
  type EditorProjectDto,
  type ExportPresetId,
  type HudBurnInOptions,
  type SaveEditorProjectInput,
  type TimelineSegment,
} from '@viofosync/shared';
import { JourneyMapComponent } from '../archive/journey-map.component';
import { EditorApiService } from './editor-api.service';
import { EditorCompositorComponent } from './editor-compositor.component';
import { EditorInspectorComponent } from './editor-inspector.component';
import {
  EDITOR_SHORTCUT_LEGEND,
  resolveEditorShortcut,
  runEditorShortcut,
} from './editor-shortcuts';
import {
  clampRange,
  computeDayWindow,
  createDefaultBlurBox,
  cycleValue,
  resolveCaptureAtTimestamp,
  resolveEditorInitTarget,
  resolveInitialProjectRange,
} from './editor-telemetry';
import { EditorTimelineComponent } from './editor-timeline.component';

@Component({
  selector: 'vs-editor',
  imports: [
    DialogModule,
    SplitterModule,
    EditorCompositorComponent,
    EditorInspectorComponent,
    EditorTimelineComponent,
    JourneyMapComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-[1680px] mx-auto vs-card overflow-hidden">
      <p-splitter layout="vertical" styleClass="min-h-[820px] border-0">
        <ng-template #panel>
          <p-splitter layout="horizontal" styleClass="h-full border-0" [panelSizes]="[64, 36]">
            <ng-template #panel>
              <div class="p-2 h-full w-full">
                <vs-editor-compositor
                  [capture]="activeLookup()?.capture ?? null"
                  [activeSegment]="activeSegment()"
                  [blurBoxes]="project().blurBoxes"
                  [hud]="project().hud"
                  [journeys]="dayDetail()?.journeys ?? []"
                  [playheadTs]="playheadTs()"
                  [playing]="playing()"
                  (timeChanged)="onCompositorTime($event)"
                  (ended)="onCaptureEnded()"
                  (blurBoxUpdated)="updateBlurBox($event)"
                />
              </div>
            </ng-template>
            <ng-template #panel>
              <div class="flex flex-col h-full w-full min-w-0">
                <div class="h-44 p-2 pb-0 shrink-0">
                  <vs-journey-map
                    [journeys]="dayDetail()?.journeys ?? []"
                    [stops]="dayDetail()?.stops ?? []"
                    [anomalies]="allAnomalies()"
                    [currentTs]="playheadTs()"
                    (seekTimestamp)="seekTo($event)"
                  />
                </div>
                <div class="flex-1 min-h-0">
                  <vs-editor-inspector
                    [dayOptions]="dayOptions()"
                    [selectedDay]="selectedDay()"
                    [savedProjects]="savedProjects()"
                    [projectId]="projectId()"
                    [title]="title()"
                    [saving]="saving()"
                    [activeSegment]="activeSegment()"
                    [channels]="availableChannels()"
                    [blurBoxes]="project().blurBoxes"
                    [hud]="project().hud"
                    [defaultPreset]="project().defaultPreset"
                    (daySelected)="selectDay($event)"
                    (projectLoaded)="loadProject($event)"
                    (titleChange)="title.set($event)"
                    (saveRequested)="saveProject()"
                    (newRequested)="resetProject()"
                    (deleteRequested)="deleteProject()"
                    (exportRequested)="exportProject()"
                    (segmentPatched)="patchActiveSegment($event)"
                    (splitRequested)="splitAtPlayhead()"
                    (mergeRequested)="mergeSegment($event)"
                    (addBlurRequested)="addBlurBox()"
                    (blurUpdated)="updateBlurBox($event)"
                    (removeBlurRequested)="removeBlurBox($event)"
                    (hudChanged)="updateHud($event)"
                    (presetChange)="updatePreset($event)"
                  />
                </div>
              </div>
            </ng-template>
          </p-splitter>
        </ng-template>
        <ng-template #panel>
          <vs-editor-timeline
            class="w-full h-full"
            [captures]="captures()"
            [journeys]="dayDetail()?.journeys ?? []"
            [anomalies]="allAnomalies()"
            [segments]="project().segments"
            [selectedSegmentId]="selectedSegmentId() ?? activeSegment()?.id ?? null"
            [rangeStart]="rangeStart()"
            [rangeEnd]="rangeEnd()"
            [inTs]="inTs()"
            [outTs]="outTs()"
            [playheadTs]="playheadTs()"
            [playing]="playing()"
            [zoom]="zoom()"
            (togglePlay)="togglePlay()"
            (stepFrame)="stepSeconds($event / 30)"
            (splitRequested)="splitAtPlayhead()"
            (helpRequested)="helpOpen.set(true)"
            (zoomChange)="zoom.set($event)"
            (seekRequested)="seekTo($event)"
            (segmentSelected)="selectedSegmentId.set($event)"
            (trimChanged)="applyTrim($event.inTs, $event.outTs)"
            (boundaryMoved)="moveBoundary($event.index, $event.ts)"
          />
        </ng-template>
      </p-splitter>
    </div>

    <p-dialog header="Keyboard Shortcuts" [(visible)]="helpOpen" [modal]="true" [style]="{ width: '26rem' }">
      <div class="flex flex-col gap-2 text-xs">
        @for (item of shortcutLegend; track item.keys) {
          <div class="flex items-center justify-between border-b border-[var(--vs-border)] pb-1.5">
            <span class="font-mono vs-surface-alt rounded px-2 py-0.5">{{ item.keys }}</span>
            <span class="text-[var(--vs-muted)]">{{ item.label }}</span>
          </div>
        }
      </div>
    </p-dialog>
  `,
})
export class EditorComponent implements OnInit {
  private readonly api = inject(EditorApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  @ViewChild(EditorCompositorComponent) private compositor?: EditorCompositorComponent;

  readonly shortcutLegend = EDITOR_SHORTCUT_LEGEND;
  readonly dayOptions = signal<string[]>([]);
  readonly selectedDay = signal<string | null>(null);
  readonly dayDetail = signal<ArchiveDayDetailDto | null>(null);
  readonly savedProjects = signal<EditorProjectDto[]>([]);
  readonly projectId = signal<number | null>(null);
  readonly title = signal('Untitled Edit');
  readonly saving = signal(false);
  readonly playing = signal(false);
  readonly zoom = signal(1);
  readonly helpOpen = signal(false);
  readonly selectedSegmentId = signal<string | null>(null);

  readonly rangeStart = signal(0);
  readonly rangeEnd = signal(60);
  readonly inTs = signal(0);
  readonly outTs = signal(60);
  readonly playheadTs = signal(0);
  readonly project = signal<EditorProjectAst>(createDefaultProjectAst(0, 60));

  readonly captures = computed(() => this.dayDetail()?.captures ?? []);
  readonly allAnomalies = computed(() => this.captures().flatMap((c) => c.anomalies));
  readonly availableChannels = computed(() => {
    const set = new Set<string>(['front']);
    for (const c of this.captures()) for (const ch of c.channels) set.add(ch);
    return [...set];
  });
  readonly activeLookup = computed(() => resolveCaptureAtTimestamp(this.captures(), this.playheadTs()));
  readonly activeSegment = computed(() => findActiveSegmentAt(this.project().segments, this.playheadTs()));

  async ngOnInit(): Promise<void> {
    const [days, projects] = await Promise.all([this.api.listDays(), this.api.listProjects()]);
    this.dayOptions.set(days);
    this.savedProjects.set(projects);

    const qp = this.route.snapshot.queryParamMap;
    const target = resolveEditorInitTarget(qp.get('projectId'), qp.get('day'), qp.get('ts'), days);
    if (target.mode === 'project') await this.loadProject(target.id);
    else if (target.mode === 'day') await this.selectDay(target.day, target.focusTs);
  }

  @HostListener('window:keydown', ['$event'])
  onKeyDown(ev: KeyboardEvent): void {
    const action = resolveEditorShortcut(ev);
    if (!action) return;
    ev.preventDefault();
    runEditorShortcut(action, {
      togglePlay: () => this.togglePlay(),
      markIn: () => this.applyTrim(this.playheadTs(), this.outTs()),
      markOut: () => this.applyTrim(this.inTs(), this.playheadTs()),
      splitAtPlayhead: () => this.splitAtPlayhead(),
      cycleMainCamera: () => this.cycleMainCamera(),
      cycleLayout: () => this.cycleLayout(),
      toggleMute: () => this.toggleMute(),
      addBlurBox: () => this.addBlurBox(),
      stepSeconds: (d) => this.stepSeconds(d),
      zoomBy: (d) => this.zoom.update((z) => Math.max(1, Math.min(12, z + d))),
      toggleHelp: () => this.helpOpen.update((v) => !v),
    });
  }

  async selectDay(day: string, focusTs?: number): Promise<void> {
    this.selectedDay.set(day);
    const detail = await this.api.loadDay(day);
    this.dayDetail.set(detail);
    if (detail.captures.length === 0) return;
    const win = computeDayWindow(detail, focusTs);
    const range = resolveInitialProjectRange(win, focusTs);
    this.rangeStart.set(win.start);
    this.rangeEnd.set(win.end);
    this.inTs.set(range.inTs);
    this.outTs.set(range.outTs);
    this.playheadTs.set(range.playheadTs);
    const chs = this.availableChannels();
    this.project.set(createDefaultProjectAst(range.inTs, range.outTs, chs[0] ?? 'front', chs[1] ?? null));
    this.projectId.set(null);
    this.title.set(`Edit ${day}`);
  }

  async loadProject(id: number): Promise<void> {
    const dto = await this.api.getProject(id);
    if (dto.date) {
      await this.selectDay(dto.date, dto.in_ts);
    }
    this.projectId.set(dto.id);
    this.title.set(dto.title);
    this.inTs.set(dto.in_ts);
    this.outTs.set(dto.out_ts);
    this.playheadTs.set(dto.in_ts);
    this.project.set(dto.project);
  }

  resetProject(): void {
    const start = this.rangeStart();
    const end = Math.min(this.rangeEnd(), start + 60);
    const chs = this.availableChannels();
    this.projectId.set(null);
    this.title.set(`Edit ${this.selectedDay() ?? 'New'}`);
    this.inTs.set(start);
    this.outTs.set(Math.max(start + 2, end));
    this.playheadTs.set(start);
    this.project.set(createDefaultProjectAst(this.inTs(), this.outTs(), chs[0] ?? 'front', chs[1] ?? null));
  }

  private buildSavePayload(): SaveEditorProjectInput {
    return {
      title: this.title().trim() || 'Untitled Edit',
      date: this.selectedDay(),
      in_ts: this.inTs(),
      out_ts: this.outTs(),
      project: this.project(),
    };
  }

  async saveProject(): Promise<number | null> {
    this.saving.set(true);
    try {
      const saved = await this.api.saveProject(this.projectId(), this.buildSavePayload());
      this.projectId.set(saved.id);
      this.savedProjects.set(await this.api.listProjects());
      return saved.id;
    } finally {
      this.saving.set(false);
    }
  }

  async deleteProject(): Promise<void> {
    const id = this.projectId();
    if (!id) return;
    await this.api.deleteProject(id);
    this.savedProjects.set(await this.api.listProjects());
    this.resetProject();
  }

  async exportProject(): Promise<void> {
    const id = await this.saveProject();
    if (id) void this.router.navigate(['/exports'], { queryParams: { projectId: id } });
  }

  togglePlay(): void {
    this.playing.update((v) => !v);
  }

  seekTo(ts: number): void {
    const clamped = clampRange(ts, this.rangeStart(), this.rangeEnd());
    this.playheadTs.set(clamped);
    const lookup = resolveCaptureAtTimestamp(this.captures(), clamped);
    if (lookup) this.compositor?.seekToOffset(lookup.offsetS);
  }

  stepSeconds(delta: number): void {
    this.playing.set(false);
    this.seekTo(this.playheadTs() + delta);
  }

  onCompositorTime(ts: number): void {
    this.playheadTs.set(ts);
    if (this.playing() && ts >= this.outTs()) this.playing.set(false);
  }

  onCaptureEnded(): void {
    const next = this.activeLookup()?.nextCapture;
    if (next && next.key_ts < this.outTs()) this.playheadTs.set(next.key_ts);
    else this.playing.set(false);
  }

  applyTrim(inTs: number, outTs: number): void {
    const trimmed = clampTrimBounds(this.rangeStart(), this.rangeEnd(), inTs, outTs, this.project().segments);
    this.inTs.set(trimmed.inTs);
    this.outTs.set(trimmed.outTs);
    this.project.update((p) => ({ ...p, segments: trimmed.segments }));
  }

  splitAtPlayhead(): void {
    const next = splitSegmentAt(this.project().segments, this.playheadTs());
    this.project.update((p) => ({ ...p, segments: next }));
  }

  moveBoundary(index: number, ts: number): void {
    const next = moveSegmentBoundary(this.project().segments, index, ts);
    this.project.update((p) => ({ ...p, segments: next }));
  }

  mergeSegment(segId: string): void {
    const next = mergeSegmentWithPrevious(this.project().segments, segId);
    this.project.update((p) => ({ ...p, segments: next }));
  }

  patchActiveSegment(patch: Partial<Omit<TimelineSegment, 'id' | 'startTs' | 'endTs'>>): void {
    const targetId = this.selectedSegmentId() ?? this.activeSegment()?.id;
    if (!targetId) return;
    this.project.update((p) => ({ ...p, segments: updateSegmentPatch(p.segments, targetId, patch) }));
  }

  private cycleMainCamera(): void {
    const seg = this.activeSegment();
    const chs = this.availableChannels();
    if (seg && chs.length >= 2) this.patchActiveSegment({ mainChannel: cycleValue(chs, seg.mainChannel) });
  }

  private cycleLayout(): void {
    const seg = this.activeSegment();
    if (seg) this.patchActiveSegment({ layout: cycleValue(COLLAGE_LAYOUT_IDS, seg.layout) });
  }

  private toggleMute(): void {
    const seg = this.activeSegment();
    if (seg) this.patchActiveSegment({ muted: !seg.muted });
  }

  addBlurBox(): void {
    const box: BlurBox = createDefaultBlurBox(
      this.activeSegment()?.mainChannel ?? 'front',
      this.playheadTs(),
      this.inTs(),
      this.outTs(),
    );
    this.project.update((p) => ({ ...p, blurBoxes: [...p.blurBoxes, box] }));
  }

  updateBlurBox(updated: BlurBox): void {
    this.project.update((p) => ({
      ...p,
      blurBoxes: p.blurBoxes.map((b) => (b.id === updated.id ? updated : b)),
    }));
  }

  removeBlurBox(id: string): void {
    this.project.update((p) => ({ ...p, blurBoxes: p.blurBoxes.filter((b) => b.id !== id) }));
  }

  updateHud(hud: HudBurnInOptions): void {
    this.project.update((p) => ({ ...p, hud }));
  }

  updatePreset(defaultPreset: ExportPresetId): void {
    this.project.update((p) => ({ ...p, defaultPreset }));
  }
}
