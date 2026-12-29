import { describe, expect, it } from 'vitest';
import { WsProgressService } from './ws-progress.service';
import { formatBytes } from './format';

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
    svc.disconnect();
  });
});

describe('format utilities', () => {
  it('formats byte sizes cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1024 * 1024 * 25)).toBe('25 MB');
  });
});
