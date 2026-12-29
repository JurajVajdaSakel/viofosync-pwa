import { describe, expect, it } from 'vitest';
import { WsProgressService } from '../../core/ws-progress.service';
import { resolveInitialExportSource } from './exports-helpers';

describe('exports frontend helpers & surgical WS updates', () => {
  it('resolves initial export source from query params', () => {
    expect(resolveInitialExportSource('42', null, null)).toEqual({
      mode: 'project',
      projectId: 42,
      day: null,
      ts: null,
    });
    expect(resolveInitialExportSource(null, '2026-03-15', '1742047200')).toEqual({
      mode: 'day',
      projectId: null,
      day: '2026-03-15',
      ts: 1742047200,
    });
  });

  it('updates exportProgress surgically and bumps exportVersion on export_changed', () => {
    const ws = new WsProgressService();
    expect(ws.exportVersion()).toBe(0);
    ws.applyEvent({ type: 'export_progress', data: { job_id: 7, progress: 0.42, state: 'running', phase: 'encoding' } });
    expect(ws.exportProgress()[7]).toMatchObject({ progress: 0.42, state: 'running' });
    expect(ws.exportVersion()).toBe(0);

    ws.applyEvent({ type: 'export_changed', data: { job_id: 7, state: 'done' } });
    expect(ws.exportVersion()).toBe(1);
    ws.ngOnDestroy();
  });
});
