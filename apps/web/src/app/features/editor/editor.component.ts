import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  OnDestroy,
  OnInit,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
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
import { VsDialogComponent, VsTooltipDirective } from '../../shared/ui';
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
    VsDialogComponent,
    VsTooltipDirective,
    EditorCompositorComponent,
    EditorInspectorComponent,
    EditorTimelineComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="h-[calc(100dvh-76px)] min-h-[540px] w-full vs-card overflow-hidden flex flex-col"
      (pointermove)="onDividerMove($event)"
      (pointerup)="draggingDivider = false"
      (pointercancel)="draggingDivider = false"
    >
      <!-- Top Workspace: Compositor Stage + Full-Height Tabbed Inspector -->
      <div class="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        <div class="relative flex-1 min-w-0 min-h-[240px] p-2">
          @if (loadingDay()) {
            <div class="pointer-events-none absolute top-4 right-4 z-30 rounded-md bg-slate-900/85 px-2.5 py-1 text-[11px] font-medium text-sky-300 border border-sky-500/40 shadow">
              Loading day…
            </div>
          }
          <vs-editor-compositor
            [capture]="activeLookup()?.capture ?? null"
            [activeSegment]="activeSegment()"
            [blurBoxes]="project().blurBoxes"
            [hud]="project().hud"
            [journeys]="dayDetail()?.journeys ?? []"
            [playheadTs]="playheadTs()"
            [playing]="playing()"
            [rate]="playbackRate()"
            (timeChanged)="onCompositorTime($event)"
            (ended)="onCaptureEnded()"
            (blurBoxUpdated)="updateBlurBox($event)"
          />
        </div>
        <aside class="w-full lg:w-80 xl:w-96 shrink-0 h-[280px] lg:h-full border-t lg:border-t-0 lg:border-l border-[var(--vs-border)] min-h-0 overflow-hidden">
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
            [journeys]="dayDetail()?.journeys ?? []"
            [stops]="dayDetail()?.stops ?? []"
            [anomalies]="allAnomalies()"
            [playheadTs]="playheadTs()"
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
            (seekRequested)="seekTo($event)"
          />
        </aside>
      </div>

      <!-- Draggable Horizontal Timeline Resize Divider -->
      <div
        class="h-1.5 shrink-0 bg-[var(--vs-border)] hover:bg-[var(--vs-accent)] cursor-row-resize transition-colors"
        vsTooltip="Drag up or down to resize the timeline track area"
        (pointerdown)="startDividerDrag($event)"
      ></div>

      <!-- Bottom Multi-Track Timeline -->
      <div class="shrink-0 min-h-0 overflow-hidden" [style.height.px]="timelineHeightPx()">
        <vs-editor-timeline
          class="w-full h-full block"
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
          [rate]="playbackRate()"
          (togglePlay)="togglePlay()"
          (stepFrame)="stepSeconds($event / 30)"
          (splitRequested)="splitAtPlayhead()"
          (helpRequested)="helpOpen.set(true)"
          (zoomChange)="zoom.set($event)"
          (rateChange)="playbackRate.set($event)"
          (seekRequested)="seekTo($event)"
          (segmentSelected)="selectedSegmentId.set($event)"
          (trimChanged)="applyTrim($event.inTs, $event.outTs)"
          (boundaryMoved)="moveBoundary($event.index, $event.ts)"
        />
      </div>
    </div>

    <vs-dialog header="Keyboard Shortcuts" [(visible)]="helpOpen" maxWidth="26rem">
      <div class="flex flex-col gap-2 text-xs">
        @for (item of shortcutLegend; track item.keys) {
          <div class="flex items-center justify-between border-b border-[var(--vs-border)] pb-1.5">
            <span class="font-mono vs-surface-alt rounded px-2 py-0.5">{{ item.keys }}</span>
            <span class="text-[var(--vs-muted)]">{{ item.label }}</span>
          </div>
        }
      </div>
    </vs-dialog>
  `,
})
export class EditorComponent implements OnInit, OnDestroy {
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
  readonly loadingDay = signal(false);
  readonly playing = signal(false);
  readonly playbackRate = signal(1);
  readonly zoom = signal(1);
  readonly helpOpen = signal(false);
  readonly selectedSegmentId = signal<string | null>(null);
  readonly timelineHeightPx = signal(240);

  readonly rangeStart = signal(0);
  readonly rangeEnd = signal(60);
  readonly inTs = signal(0);
  readonly outTs = signal(60);
  readonly playheadTs = signal(0);
  readonly project = signal<EditorProjectAst>(createDefaultProjectAst(0, 60));

  draggingDivider = false;
  private dragStartY = 0;
  private dragStartH = 240;
  private dividerRafId: number | null = null;
  private pendingDividerY = 0;
  private dayLoadSeq = 0;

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

  ngOnDestroy(): void {
    if (this.dividerRafId !== null) {
      cancelAnimationFrame(this.dividerRafId);
      this.dividerRafId = null;
    }
  }

  startDividerDrag(ev: PointerEvent): void {
    ev.preventDefault();
    this.draggingDivider = true;
    this.dragStartY = ev.clientY;
    this.dragStartH = this.timelineHeightPx();
  }

  onDividerMove(ev: PointerEvent): void {
    if (!this.draggingDivider) return;
    this.pendingDividerY = ev.clientY;
    if (this.dividerRafId !== null) return;
    this.dividerRafId = requestAnimationFrame(() => {
      this.dividerRafId = null;
      if (!this.draggingDivider) return;
      const delta = this.dragStartY - this.pendingDividerY;
      this.timelineHeightPx.set(Math.max(170, Math.min(420, this.dragStartH + delta)));
    });
  }

  @HostListener('window:keydown', ['$event'])
  onKeyDown(ev: KeyboardEvent): void {
    const action = resolveEditorShortcut(ev);
    if (!action) return;
    ev.preventDefault();
    runEditorShortcut(action, {
      togglePlay: () => this.togglePlay(),
      shuttleBack: () => this.shuttleBack(),
      shuttleStop: () => this.shuttleStop(),
      shuttleForward: () => this.shuttleForward(),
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
    const seq = ++this.dayLoadSeq;
    this.selectedDay.set(day);
    this.loadingDay.set(true);
    try {
      const detail = await this.api.loadDay(day);
      if (seq !== this.dayLoadSeq) return;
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
    } finally {
      if (seq === this.dayLoadSeq) this.loadingDay.set(false);
    }
  }

  async loadProject(id: number): Promise<void> {
    const dto = await this.api.getProject(id);
    if (dto.date) await this.selectDay(dto.date, dto.in_ts);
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

  private shuttleBack(): void {
    const speeds = [0.5, 1, 1.5, 2];
    const idx = speeds.indexOf(this.playbackRate());
    if (this.playing() && idx > 0) {
      this.playbackRate.set(speeds[idx - 1]);
      return;
    }
    this.playing.set(false);
    this.stepSeconds(-2);
  }

  private shuttleStop(): void {
    this.playing.set(false);
    this.playbackRate.set(1);
  }

  private shuttleForward(): void {
    const speeds = [0.5, 1, 1.5, 2];
    if (!this.playing()) {
      this.playbackRate.set(1);
      this.playing.set(true);
      return;
    }
    const idx = speeds.indexOf(this.playbackRate());
    if (idx >= 0 && idx < speeds.length - 1) {
      this.playbackRate.set(speeds[idx + 1]);
    }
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
    this.project.update((p) => ({ ...p, segments: splitSegmentAt(p.segments, this.playheadTs()) }));
  }

  moveBoundary(index: number, ts: number): void {
    this.project.update((p) => ({ ...p, segments: moveSegmentBoundary(p.segments, index, ts) }));
  }

  mergeSegment(segId: string): void {
    this.project.update((p) => ({ ...p, segments: mergeSegmentWithPrevious(p.segments, segId) }));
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
