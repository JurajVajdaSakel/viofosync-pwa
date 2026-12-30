export type EditorShortcutAction =
  | 'toggle_play'
  | 'shuttle_back'
  | 'shuttle_stop'
  | 'shuttle_fwd'
  | 'mark_in'
  | 'mark_out'
  | 'split_segment'
  | 'cycle_main_camera'
  | 'cycle_layout'
  | 'toggle_mute'
  | 'add_blur_box'
  | 'step_back_1s'
  | 'step_fwd_1s'
  | 'step_back_5s'
  | 'step_fwd_5s'
  | 'step_frame_back'
  | 'step_frame_fwd'
  | 'zoom_in'
  | 'zoom_out'
  | 'toggle_help';

interface ShortcutLegendEntry {
  keys: string;
  label: string;
}

export const EDITOR_SHORTCUT_LEGEND: readonly ShortcutLegendEntry[] = [
  { keys: 'Space', label: 'Play / pause' },
  { keys: 'J / K / L', label: 'Shuttle slow/back · pause · play 1×/1.5×/2×' },
  { keys: 'I / O', label: 'Set In / Out trim handle at playhead' },
  { keys: 'S', label: 'Split segment at playhead' },
  { keys: 'C', label: 'Cycle main camera angle' },
  { keys: 'P', label: 'Cycle collage / PiP layout' },
  { keys: 'M', label: 'Toggle audio mute on active segment' },
  { keys: 'B', label: 'Add privacy blur box at playhead' },
  { keys: '← / →', label: 'Step ±1s (hold Shift for ±5s)' },
  { keys: ', / .', label: 'Step ±1 frame (30 fps)' },
  { keys: '+ / -', label: 'Zoom timeline in / out' },
  { keys: '?', label: 'Show / hide this shortcut dialog' },
];

const SIMPLE_KEY_MAP: Readonly<Record<string, EditorShortcutAction>> = {
  ' ': 'toggle_play',
  j: 'shuttle_back',
  k: 'shuttle_stop',
  l: 'shuttle_fwd',
  i: 'mark_in',
  o: 'mark_out',
  s: 'split_segment',
  c: 'cycle_main_camera',
  p: 'cycle_layout',
  m: 'toggle_mute',
  b: 'add_blur_box',
  ',': 'step_frame_back',
  '.': 'step_frame_fwd',
  '+': 'zoom_in',
  '=': 'zoom_in',
  '-': 'zoom_out',
  _: 'zoom_out',
  '?': 'toggle_help',
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function resolveEditorShortcut(ev: {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  target?: EventTarget | null;
}): EditorShortcutAction | null {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return null;
  if (isEditableTarget(ev.target ?? null)) return null;
  if (ev.key === 'ArrowLeft') return ev.shiftKey ? 'step_back_5s' : 'step_back_1s';
  if (ev.key === 'ArrowRight') return ev.shiftKey ? 'step_fwd_5s' : 'step_fwd_1s';
  return SIMPLE_KEY_MAP[ev.key.toLowerCase()] ?? null;
}

export function isZoomWheel(ev: WheelEvent): boolean {
  return ev.ctrlKey || ev.metaKey;
}

export interface EditorShortcutContext {
  togglePlay(): void;
  shuttleBack(): void;
  shuttleStop(): void;
  shuttleForward(): void;
  markIn(): void;
  markOut(): void;
  splitAtPlayhead(): void;
  cycleMainCamera(): void;
  cycleLayout(): void;
  toggleMute(): void;
  addBlurBox(): void;
  stepSeconds(delta: number): void;
  zoomBy(delta: number): void;
  toggleHelp(): void;
}

export function runEditorShortcut(action: EditorShortcutAction, ctx: EditorShortcutContext): void {
  const table: Record<EditorShortcutAction, () => void> = {
    toggle_play: () => ctx.togglePlay(),
    shuttle_back: () => ctx.shuttleBack(),
    shuttle_stop: () => ctx.shuttleStop(),
    shuttle_fwd: () => ctx.shuttleForward(),
    mark_in: () => ctx.markIn(),
    mark_out: () => ctx.markOut(),
    split_segment: () => ctx.splitAtPlayhead(),
    cycle_main_camera: () => ctx.cycleMainCamera(),
    cycle_layout: () => ctx.cycleLayout(),
    toggle_mute: () => ctx.toggleMute(),
    add_blur_box: () => ctx.addBlurBox(),
    step_back_1s: () => ctx.stepSeconds(-1),
    step_fwd_1s: () => ctx.stepSeconds(1),
    step_back_5s: () => ctx.stepSeconds(-5),
    step_fwd_5s: () => ctx.stepSeconds(5),
    step_frame_back: () => ctx.stepSeconds(-1 / 30),
    step_frame_fwd: () => ctx.stepSeconds(1 / 30),
    zoom_in: () => ctx.zoomBy(1),
    zoom_out: () => ctx.zoomBy(-1),
    toggle_help: () => ctx.toggleHelp(),
  };
  table[action]();
}
