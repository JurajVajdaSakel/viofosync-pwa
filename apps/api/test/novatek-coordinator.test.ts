import { describe, expect, it } from 'vitest';
import { CameraConnectionCoordinator, CameraUnreachableError } from '../src/cameras/coordinator.service.js';
import { DestructiveCommandError, NovatekService } from '../src/novatek/novatek.service.js';

describe('CameraConnectionCoordinator & Novatek safety', () => {
  it('enforces max 3 concurrent HTTP connections and mutex=1 for control commands', async () => {
    const coord = new CameraConnectionCoordinator();
    let activeHttp = 0;
    let peakHttp = 0;

    await Promise.all(
      Array.from({ length: 10 }, () =>
        coord.runHttp('192.168.1.10', async () => {
          activeHttp += 1;
          peakHttp = Math.max(peakHttp, activeHttp);
          await new Promise((r) => setTimeout(r, 15));
          activeHttp -= 1;
        }),
      ),
    );
    expect(peakHttp).toBeLessThanOrEqual(3);

    let activeCtrl = 0;
    let peakCtrl = 0;
    await Promise.all(
      Array.from({ length: 5 }, () =>
        coord.runControl('192.168.1.10', async () => {
          activeCtrl += 1;
          peakCtrl = Math.max(peakCtrl, activeCtrl);
          await new Promise((r) => setTimeout(r, 10));
          activeCtrl -= 1;
        }),
      ),
    );
    expect(peakCtrl).toBe(1);
  });

  it('orders active online address first and fails over only on CameraUnreachableError', async () => {
    const coord = new CameraConnectionCoordinator();
    expect(coord.orderCandidates('primary.local', 'alt.local', 'alt.local')).toEqual([
      'alt.local',
      'primary.local',
    ]);

    const visited: string[] = [];
    const res = await coord.withFailover(['primary.local', 'alt.local'], async (addr) => {
      visited.push(addr);
      if (addr === 'primary.local') throw new CameraUnreachableError('timeout');
      return 'ok-from-alt';
    });
    expect(visited).toEqual(['primary.local', 'alt.local']);
    expect(res).toEqual({ address: 'alt.local', result: 'ok-from-alt' });

    const visited2: string[] = [];
    await expect(
      coord.withFailover(['primary.local', 'alt.local'], async (addr) => {
        visited2.push(addr);
        throw new DestructiveCommandError('blocked');
      }),
    ).rejects.toThrow(DestructiveCommandError);
    expect(visited2).toEqual(['primary.local']);
  });

  it('refuses DESTRUCTIVE_CMDS before any HTTP request is issued', async () => {
    const coord = new CameraConnectionCoordinator();
    const novatek = new NovatekService(coord);
    for (const cmd of [3010, 3011, 3013, 3018, 3023, 4003, 8230, 9316, 9317]) {
      await expect(novatek.setSetting('127.0.0.1:1', cmd, 0)).rejects.toThrow(DestructiveCommandError);
    }
  });

  it('readOverview queries cmd=3012 only once across info, catalog, gps, and geofence', async () => {
    const http = await import('node:http');
    const counts = new Map<string, number>();
    const srv = http.createServer((req, res) => {
      const cmd = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('cmd') ?? '';
      counts.set(cmd, (counts.get(cmd) ?? 0) + 1);
      res.writeHead(200, { 'content-type': 'text/xml' });
      if (cmd === '3012') res.end('<Function><String>A329S_V1.0_20260101</String></Function>');
      else if (cmd === '3014') res.end('<Function><Cmd>2001</Cmd><Status>1</Status></Function>');
      else if (cmd === '8058') res.end('<Function><lat>0</lat><lng>0</lng></Function>');
      else res.end('<Function><Status>0</Status></Function>');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const port = (srv.address() as { port: number }).port;
      const novatek = new NovatekService(new CameraConnectionCoordinator());
      const ov = await novatek.readOverview(`127.0.0.1:${port}`);
      expect(ov.info.model).toBe('A329S');
      expect(ov.catalog.model).toBe('A329S');
      expect(ov.gps.supported).toBe(true);
      expect(ov.geofence.supported).toBe(false);
      expect(counts.get('3012')).toBe(1);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
