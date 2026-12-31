import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { WebSocketServer, WebSocket } from 'ws';
import type { SyncErrorPayload, SyncStatusPayload, WsEvent } from '@viofosync/shared';
import { AuthService, SESSION_COOKIE, parseCookieHeader } from '../auth/auth.service.js';

@Injectable()
export class HubService implements OnModuleDestroy {
  private readonly clients = new Set<WebSocket>();
  private readonly alive = new WeakMap<WebSocket, boolean>();
  private readonly statusListeners = new Set<(status: SyncStatusPayload) => void>();
  private readonly syncTriggerListeners = new Set<() => void>();
  private readonly sdUsageByAddress = new Map<string, { usedBytes: number; fileCount: number; sampledAt: number }>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private wss: WebSocketServer | null = null;

  lastState: SyncStatusPayload = {
    running: false,
    state: 'idle',
    phase: null,
    source: null,
    dashcam_online: null,
    dashcam_address: null,
    camera_voltage_v: null,
    camera_acc_connected: null,
    camera_ssd_free_bytes: null,
    last_cycle_at: null,
    next_cycle_at: null,
    pending_count: 0,
    pending_bytes: 0,
    active_file: null,
    error: null,
  };

  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  attachToServer(httpServer: {
    on: (
      event: 'upgrade',
      listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void,
    ) => void;
  }): void {
    if (this.wss) return;
    this.wss = new WebSocketServer({ noServer: true });
    this.heartbeatTimer = setInterval(() => {
      for (const ws of this.clients) {
        if (this.alive.get(ws) === false) {
          this.clients.delete(ws);
          try {
            ws.terminate();
          } catch {
            // Ignore
          }
          continue;
        }
        this.alive.set(ws, false);
        try {
          ws.ping();
        } catch {
          this.clients.delete(ws);
        }
      }
    }, 30_000);
    this.heartbeatTimer.unref();

    httpServer.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/api/progress') {
        socket.destroy();
        return;
      }

      if (!this.isOriginAllowed(req)) {
        this.wss!.handleUpgrade(req, socket, head, (ws) => ws.close(4403, 'origin mismatch'));
        return;
      }

      const cookies = parseCookieHeader(req.headers.cookie);
      const token = cookies[SESSION_COOKIE];
      if (this.auth.passwordRequired && !this.auth.validateSession(token)) {
        this.wss!.handleUpgrade(req, socket, head, (ws) => ws.close(4401, 'unauthorized'));
        return;
      }

      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.clients.add(ws);
        this.alive.set(ws, true);
        ws.on('pong', () => this.alive.set(ws, true));
        this.sendTo(ws, { type: 'snapshot', data: this.lastState });
        ws.on('close', () => this.clients.delete(ws));
        ws.on('error', () => this.clients.delete(ws));
      });
    });
  }

  private isOriginAllowed(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin) return true;
    const host = (req.headers.host ?? '').toLowerCase();
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }

  onStatusChange(listener: (status: SyncStatusPayload) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  onSyncTrigger(listener: () => void): () => void {
    this.syncTriggerListeners.add(listener);
    return () => {
      this.syncTriggerListeners.delete(listener);
    };
  }

  requestSyncTrigger(): void {
    for (const fn of this.syncTriggerListeners) fn();
  }

  private normalizeAddrKey(address: string): string {
    return address.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
  }

  recordSdUsage(address: string, usedBytes: number, fileCount: number): void {
    const key = this.normalizeAddrKey(address);
    if (!key) return;
    this.sdUsageByAddress.set(key, {
      usedBytes: Math.max(0, Math.round(usedBytes)),
      fileCount: Math.max(0, Math.floor(fileCount)),
      sampledAt: Math.floor(Date.now() / 1000),
    });
  }

  adjustSdUsage(address: string, deltaBytes: number): void {
    const key = this.normalizeAddrKey(address);
    const current = this.sdUsageByAddress.get(key);
    if (!current || !Number.isFinite(deltaBytes)) return;
    this.sdUsageByAddress.set(key, {
      usedBytes: Math.max(0, Math.round(current.usedBytes + deltaBytes)),
      fileCount: current.fileCount,
      sampledAt: Math.floor(Date.now() / 1000),
    });
  }

  getSdUsage(address: string): { usedBytes: number; fileCount: number; sampledAt: number } | null {
    return this.sdUsageByAddress.get(this.normalizeAddrKey(address)) ?? null;
  }

  updateStatus(patch: Partial<SyncStatusPayload>): void {
    this.lastState = { ...this.lastState, ...patch };
    this.broadcast({ type: 'sync_status', data: this.lastState });
    for (const fn of this.statusListeners) fn(this.lastState);
  }

  /**
   * Preserves sticky `auth_failure` errors when a transient kind-less error
   * fires (matching Phase 0 Fix 4).
   */
  setSyncError(err: SyncErrorPayload | null): void {
    if (err && !err.kind && this.lastState.error?.kind === 'auth_failure') {
      return;
    }
    this.lastState = { ...this.lastState, error: err };
    this.broadcast({ type: 'sync_error', data: err });
  }

  broadcast(event: WsEvent): void {
    if (this.clients.size === 0) return;
    const encoded = JSON.stringify(event);
    for (const ws of this.clients) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(encoded);
        } catch {
          this.clients.delete(ws);
        }
      }
    }
  }

  private sendTo(ws: WebSocket, event: WsEvent): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(event));
    } catch {
      this.clients.delete(ws);
    }
  }

  onModuleDestroy(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const ws of this.clients) {
      try {
        ws.close();
      } catch {
        // Ignore
      }
    }
    this.clients.clear();
    this.statusListeners.clear();
    this.syncTriggerListeners.clear();
    this.wss?.close();
    this.wss = null;
  }
}
