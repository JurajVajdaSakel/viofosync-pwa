import '@angular/compiler';
import { HttpErrorResponse, HttpRequest, HttpResponse } from '@angular/common/http';
import { EnvironmentInjector, createEnvironmentInjector, runInInjectionContext } from '@angular/core';
import { Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { ArchiveCaptureGroupDto, ArchiveJourneyDto } from '@viofosync/shared';
import { filterCapturesForJourney, resolveJourneyStartCaptureKey } from '../features/archive/map-types';
import { authCsrfInterceptor } from './auth-csrf.interceptor';
import { AuthStore } from './auth.store';
import { WsProgressService } from './ws-progress.service';
import { formatBytes, formatClockHm } from './format';
import { buildMapStyle } from './map-style';

describe('WsProgressService surgical signal updates', () => {
  it('updates keyed itemProgress and exportProgress maps without dropping sibling entries', () => {
    const svc = new WsProgressService();
    svc.applyEvent({
      type: 'item_progress',
      data: { filename: 'A.MP4', bytes_done: 50, total_bytes: 100, speed_bps: 10, eta_s: 5 },
    });
    svc.applyEvent({
      type: 'item_progress',
      data: { filename: 'B.MP4', bytes_done: 20, total_bytes: 100, speed_bps: 10, eta_s: 8 },
    });
    svc.applyEvent({
      type: 'export_progress',
      data: { job_id: 7, progress: 0.42, state: 'running' },
    });
    svc.applyEvent({
      type: 'queue_changed',
      data: { pending_count: 3, pending_bytes: 4096 },
    });

    expect(svc.itemProgress()['A.MP4'].bytes_done).toBe(50);
    expect(svc.itemProgress()['B.MP4'].bytes_done).toBe(20);
    expect(svc.exportProgress()[7].progress).toBe(0.42);
    expect(svc.syncStatus().pending_count).toBe(3);
    expect(svc.queueVersion()).toBe(1);

    // Incomplete progress for inactive files is pruned when active_file advances or clears
    svc.applyEvent({
      type: 'sync_status',
      data: { ...svc.syncStatus(), active_file: 'B.MP4' },
    });
    expect(svc.itemProgress()['A.MP4']).toBeUndefined();
    expect(svc.itemProgress()['B.MP4'].bytes_done).toBe(20);

    svc.applyEvent({
      type: 'sync_status',
      data: { ...svc.syncStatus(), active_file: null },
    });
    expect(svc.itemProgress()).toEqual({});
    svc.disconnect();
  });

  it('does not schedule reconnect on 4401/4403 auth close codes', () => {
    const origWs = globalThis.WebSocket;
    let lastInstance: { onclose?: (ev: { code: number }) => void; onopen?: () => void; close: () => void } | null = null;
    class FakeWebSocket {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(_url: string) {
        lastInstance = this;
      }
      close() {}
    }
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    try {
      const svc = new WsProgressService();
      svc.connect();
      expect(lastInstance).not.toBeNull();
      lastInstance!.onclose?.({ code: 4401 });
      expect(svc.connected()).toBe(false);
      // Should not leave a pending reconnect timer
      expect((svc as unknown as { reconnectTimer: unknown }).reconnectTimer).toBeNull();
      svc.disconnect();
    } finally {
      globalThis.WebSocket = origWs;
    }
  });
});

describe('format utilities', () => {
  it('formats byte sizes cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1024 * 1024 * 25)).toBe('25 MB');
    expect(formatClockHm(null)).toBe('—');
  });
});

describe('resolveJourneyStartCaptureKey', () => {
  const makeCap = (key_ts: number, duration_s = 60): ArchiveCaptureGroupDto => ({
    key_ts,
    kind: 'normal',
    duration_s,
    slots: {},
    channels: ['front'],
    anomalies: [],
  });
  const makeJourney = (index: number, start_ts: number, end_ts: number, capture_keys: number[]): ArchiveJourneyDto => ({
    index,
    day: '2026-12-27',
    start_ts,
    end_ts,
    start_lat: 43.65,
    start_lon: -79.38,
    end_lat: 43.66,
    end_lon: -79.37,
    start_label: 'A',
    end_label: 'B',
    start_place_kind: null,
    end_place_kind: null,
    distance_m: 1000,
    duration_s: end_ts - start_ts,
    max_speed_mps: 15,
    avg_speed_mps: 10,
    capture_keys,
    anomaly_count: 0,
    points: [],
  });

  it('picks each journey own capture_keys and falls back to overlapping/nearest rather than caps[0]', () => {
    const caps = [makeCap(1000, 60), makeCap(1060, 60), makeCap(5000, 60), makeCap(5060, 60)];
    const j1 = makeJourney(0, 1000, 1120, [1000, 1060]);
    const j2 = makeJourney(1, 5000, 5120, [5000, 5060]);
    expect(resolveJourneyStartCaptureKey(j1, caps)).toBe(1000);
    expect(resolveJourneyStartCaptureKey(j2, caps)).toBe(5000);

    // Fallback with empty capture_keys still selects the overlapping capture, not caps[0]
    const j2NoKeys = makeJourney(1, 5010, 5120, []);
    expect(resolveJourneyStartCaptureKey(j2NoKeys, caps)).toBe(5000);

    // Fallback when shifted outside all clip intervals selects nearest capture
    const jLate = makeJourney(2, 5200, 5300, []);
    expect(resolveJourneyStartCaptureKey(jLate, caps)).toBe(5060);
    expect(resolveJourneyStartCaptureKey(j1, [])).toBeNull();

    // filterCapturesForJourney strictly returns the selected journey's captures
    expect(filterCapturesForJourney(j1, caps).map((c) => c.key_ts)).toEqual([1000, 1060]);
    expect(filterCapturesForJourney(j2, caps).map((c) => c.key_ts)).toEqual([5000, 5060]);
    expect(filterCapturesForJourney(j2NoKeys, caps).map((c) => c.key_ts)).toEqual([5000, 5060]);
  });
});

describe('buildMapStyle dark/light and offline/online switching', () => {
  it('omits OSM raster tiles when allowOnlineTiles is false and switches background color by theme', () => {
    const darkOffline = buildMapStyle(true, false);
    expect(darkOffline.sources['osm']).toBeUndefined();
    expect((darkOffline.layers[0] as { paint: { 'background-color': string } }).paint['background-color']).toBe('#0f172a');

    const lightOffline = buildMapStyle(false, false);
    expect(lightOffline.sources['osm']).toBeUndefined();
    expect((lightOffline.layers[0] as { paint: { 'background-color': string } }).paint['background-color']).toBe('#f1f5f9');

    const darkOnline = buildMapStyle(true, true);
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      expect(darkOnline.sources['osm']).toBeDefined();
    }
  });
});

describe('authCsrfInterceptor', () => {
  function runWith(url: string, method: 'GET' | 'POST', status = 200) {
    const navigate = vi.fn();
    const clearSession = vi.fn();
    const injector = createEnvironmentInjector(
      [
        { provide: AuthStore, useValue: { csrfToken: () => 'tok-123', clearSession } },
        { provide: Router, useValue: { url: '/archive', navigate } },
      ],
      null as unknown as EnvironmentInjector,
    );
    let seenReq: HttpRequest<unknown> | null = null;
    const req = new HttpRequest(method, url, method === 'POST' ? {} : undefined);
    const next = (r: HttpRequest<unknown>) => {
      seenReq = r;
      if (status >= 400) return throwError(() => new HttpErrorResponse({ status, url }));
      return of(new HttpResponse({ status }));
    };
    const obs = runInInjectionContext(injector, () => authCsrfInterceptor(req, next));
    obs.subscribe({ error: () => {} });
    injector.destroy();
    return { seenReq: seenReq!, navigate, clearSession };
  }

  it('attaches X-CSRF-Token on POST and omits it on GET', () => {
    const post = runWith('/api/archive/rescan', 'POST', 200);
    expect(post.seenReq.headers.get('X-CSRF-Token')).toBe('tok-123');
    const get = runWith('/api/archive/days', 'GET', 200);
    expect(get.seenReq.headers.get('X-CSRF-Token')).toBeNull();
  });

  it('redirects to /login on 401 for normal API routes, but skips auth probes and password changes', () => {
    const normal = runWith('/api/archive/days', 'GET', 401);
    expect(normal.clearSession).toHaveBeenCalledTimes(1);
    expect(normal.navigate).toHaveBeenCalledWith(['/login']);

    const me = runWith('/api/auth/me', 'GET', 401);
    expect(me.navigate).not.toHaveBeenCalled();

    const pwd = runWith('/api/settings/password', 'POST', 401);
    expect(pwd.navigate).not.toHaveBeenCalled();
  });
});
