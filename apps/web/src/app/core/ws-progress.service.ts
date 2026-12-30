import { Injectable, OnDestroy, signal } from '@angular/core';
import type {
  ExportProgressPayload,
  ItemProgressPayload,
  LogEntryDto,
  SyncErrorPayload,
  SyncStatusPayload,
  WsEvent,
} from '@viofosync/shared';

const INITIAL_STATUS: SyncStatusPayload = {
  running: false,
  state: 'idle',
  phase: null,
  source: null,
  dashcam_online: null,
  dashcam_address: null,
  last_cycle_at: null,
  next_cycle_at: null,
  pending_count: 0,
  pending_bytes: 0,
  active_file: null,
  error: null,
};

@Injectable({ providedIn: 'root' })
export class WsProgressService implements OnDestroy {
  readonly connected = signal(false);
  readonly syncStatus = signal<SyncStatusPayload>(INITIAL_STATUS);
  readonly syncError = signal<SyncErrorPayload | null>(null);
  /** Surgical keyed progress maps so 4Hz ticks never trigger full-table rebuilds. */
  readonly itemProgress = signal<Record<string, ItemProgressPayload>>({});
  readonly exportProgress = signal<Record<number, ExportProgressPayload>>({});
  readonly queueVersion = signal(0);
  readonly archiveVersion = signal(0);
  readonly exportVersion = signal(0);
  readonly liveLogs = signal<LogEntryDto[]>([]);

  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private closedManually = false;

  connect(): void {
    if (this.ws || typeof window === 'undefined') return;
    this.closedManually = false;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/api/progress`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectAttempts = 0;
      this.connected.set(true);
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WsEvent;
        this.applyEvent(msg);
      } catch {
        // Ignore malformed frame
      }
    };
    ws.onclose = (ev) => {
      this.ws = null;
      this.connected.set(false);
      if (this.closedManually || ev.code === 4401 || ev.code === 4403) {
        return;
      }
      const delayMs = Math.min(30_000, 3_000 * 2 ** this.reconnectAttempts);
      this.reconnectAttempts += 1;
      this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
    };
    ws.onerror = () => ws.close();
  }

  disconnect(): void {
    this.closedManually = true;
    this.reconnectAttempts = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
    this.connected.set(false);
  }

  applyEvent(msg: WsEvent): void {
    switch (msg.type) {
      case 'snapshot':
      case 'sync_status':
        this.syncStatus.set(msg.data);
        this.syncError.set(msg.data.error);
        this.pruneCompletedProgress(msg.data.active_file);
        break;
      case 'sync_error':
        this.syncError.set(msg.data);
        this.syncStatus.update((s) => ({ ...s, error: msg.data }));
        break;
      case 'item_progress':
        if (msg.data.total_bytes > 0 && msg.data.bytes_done >= msg.data.total_bytes) {
          this.itemProgress.update((prev) => {
            if (!(msg.data.filename in prev)) return prev;
            const next = { ...prev };
            delete next[msg.data.filename];
            return next;
          });
        } else {
          this.itemProgress.update((prev) => ({ ...prev, [msg.data.filename]: msg.data }));
        }
        break;
      case 'export_progress':
        this.exportProgress.update((prev) => ({ ...prev, [msg.data.job_id]: msg.data }));
        break;
      case 'queue_changed':
        this.syncStatus.update((s) => ({
          ...s,
          pending_count: msg.data.pending_count,
          pending_bytes: msg.data.pending_bytes,
        }));
        this.queueVersion.update((v) => v + 1);
        break;
      case 'archive_changed':
        this.archiveVersion.update((v) => v + 1);
        break;
      case 'log_entry':
        this.liveLogs.update((prev) => [msg.data, ...prev].slice(0, 500));
        break;
      case 'export_changed':
        this.exportVersion.update((v) => v + 1);
        break;
    }
  }

  private pruneCompletedProgress(activeFile: string | null): void {
    const cur = this.itemProgress();
    let changed = false;
    const next: Record<string, ItemProgressPayload> = {};
    for (const [name, p] of Object.entries(cur)) {
      if (name !== activeFile && p.total_bytes > 0 && p.bytes_done >= p.total_bytes) {
        changed = true;
        continue;
      }
      next[name] = p;
    }
    if (changed) this.itemProgress.set(next);
  }

  ngOnDestroy(): void {
    this.disconnect();
  }
}
