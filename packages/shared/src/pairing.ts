export const PAIR_TOLERANCE_S = 3;

export function sameCapture(tsA: number, tsB: number): boolean {
  return Math.abs(tsA - tsB) <= PAIR_TOLERANCE_S;
}

export interface CaptureGroup<T> {
  keyTs: number;
  kind: string;
  slots: Record<string, T>;
}

/**
 * Group clips into synchronized multi-channel captures within PAIR_TOLERANCE_S.
 * A filled slot is never overwritten; a duplicate lens starts a new group.
 */
export function groupCaptures<T>(
  items: Iterable<T>,
  opts: {
    timestamp: (item: T) => number;
    kind: (item: T) => string;
    slot: (item: T) => string;
  },
): CaptureGroup<T>[] {
  const sorted = [...items].sort((a, b) => opts.timestamp(a) - opts.timestamp(b));
  const groups: CaptureGroup<T>[] = [];
  const openByKind = new Map<string, CaptureGroup<T>[]>();

  for (const item of sorted) {
    const ts = opts.timestamp(item);
    const kind = opts.kind(item);
    const slot = opts.slot(item);
    const list = openByKind.get(kind) ?? [];
    let target: CaptureGroup<T> | undefined;

    for (let i = list.length - 1; i >= 0; i--) {
      const g = list[i];
      if (ts - g.keyTs > PAIR_TOLERANCE_S) break;
      if (!(slot in g.slots)) {
        target = g;
        break;
      }
    }

    if (!target) {
      target = { keyTs: ts, kind, slots: {} };
      list.push(target);
      openByKind.set(kind, list);
      groups.push(target);
    }
    target.slots[slot] = item;
  }

  groups.sort((a, b) => (a.keyTs !== b.keyTs ? a.keyTs - b.keyTs : a.kind.localeCompare(b.kind)));
  return groups;
}
