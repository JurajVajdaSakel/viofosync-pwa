import { describe, expect, it } from 'vitest';
import {
  CameraConnectionCoordinator,
  CameraUnreachableError,
  StorageSwitchBusyError,
} from '../src/cameras/coordinator.service.js';
import {
  cameraPathBasename,
  formatClockStrings,
  isValidJpegBuffer,
  normalizeHdrTime,
  parseAccConnected,
  parseHdrSchedule,
  parseNonNegativeInt,
  parsePagedFileCount,
  parseStatusOk,
  parseVoltageVolts,
  sanitizeWatermarkText,
  toCameraDrivePath,
  toCameraWindowsPath,
} from '../src/novatek/novatek-parsers.js';
import { CameraValidationError, DestructiveCommandError, NovatekService } from '../src/novatek/novatek.service.js';
import { NovatekController } from '../src/novatek/novatek.controller.js';
import { HubService } from '../src/hub/hub.service.js';
import type { AuthService } from '../src/auth/auth.service.js';
import type { SettingsService } from '../src/config/settings.service.js';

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

  it('parses heartbeat, voltage normalization, ACC status, and SSD space safely', () => {
    expect(parseStatusOk({ Status: '0' })).toBe(true);
    expect(parseStatusOk({ Status: '-1' })).toBe(false);
    expect(parseStatusOk({})).toBe(false);

    expect(parseVoltageVolts({ Status: '0', Value: '12.6' })).toBe(12.6);
    expect(parseVoltageVolts({ Status: '0', String: '12.35V' })).toBe(12.35);
    expect(parseVoltageVolts({ Status: '0', Value: '12400' })).toBe(12.4);
    expect(parseVoltageVolts({ Status: '0', Value: '124' })).toBe(12.4);
    expect(parseVoltageVolts({ Status: '0', Value: '0' })).toBeNull();
    expect(parseVoltageVolts({ Status: '0', Value: '99' })).toBeNull();
    expect(parseVoltageVolts({ Status: '-1', Value: '12.6' })).toBeNull();

    expect(parseAccConnected({ Status: '0', Value: '1' })).toBe(true);
    expect(parseAccConnected({ Status: '0', Value: '0' })).toBe(false);
    expect(parseAccConnected({ Status: '-1', Value: '1' })).toBeNull();
    expect(parseAccConnected({ Status: '0', Value: '2' })).toBeNull();

    expect(parseNonNegativeInt({ Status: '0', Value: '256000000000' })).toBe(256000000000);
    expect(parseNonNegativeInt({ Status: '-1', Value: '256' })).toBeNull();
    expect(parseNonNegativeInt({ Status: '0', Value: '-5' })).toBeNull();
  });

  it('reads telemetry on A329S, pings cmd=3016, and degrades to null on error status', async () => {
    const http = await import('node:http');
    let failTelemetry = false;
    const seenCmds: string[] = [];
    const okReplies: Record<string, string> = {
      '3016': '<Function><Cmd>3016</Cmd><Status>0</Status></Function>',
      '3012': '<Function><String>A329S_V1.0_20260101</String></Function>',
      '9326': '<Function><Status>0</Status><Value>512000000000</Value></Function>',
      '9344': '<Function><Status>0</Status><Value>12450</Value></Function>',
      '9345': '<Function><Status>0</Status><Value>1</Value></Function>',
      '2016': '<Function><Status>0</Status><Value>37</Value></Function>',
    };
    const telemetryIds = new Set(['9326', '9344', '9345', '2016']);
    const srv = http.createServer((req, res) => {
      const cmd = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('cmd') ?? '';
      seenCmds.push(cmd);
      res.writeHead(200, { 'content-type': 'text/xml' });
      const body =
        failTelemetry && telemetryIds.has(cmd)
          ? '<Function><Status>-1</Status></Function>'
          : (okReplies[cmd] ?? '<Function><Status>0</Status></Function>');
      res.end(body);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const port = (srv.address() as { port: number }).port;
      const novatek = new NovatekService(new CameraConnectionCoordinator());
      const ping = await novatek.ping(`127.0.0.1:${port}`);
      expect(ping.ok).toBe(true);
      expect(ping.latency_ms).toBeGreaterThanOrEqual(0);

      const okInfo = await novatek.readInfo(`127.0.0.1:${port}`);
      expect(okInfo.ssd_free_space_bytes).toBe(512000000000);
      expect(okInfo.voltage_v).toBe(12.45);
      expect(okInfo.acc_connected).toBe(true);
      expect(okInfo.recording_elapsed_s).toBe(37);

      failTelemetry = true;
      const degraded = await novatek.readInfo(`127.0.0.1:${port}`);
      expect(degraded.ssd_free_space_bytes).toBeNull();
      expect(degraded.voltage_v).toBeNull();
      expect(degraded.acc_connected).toBeNull();
      expect(degraded.recording_elapsed_s).toBeNull();

      seenCmds.length = 0;
      const legacy = await novatek.readTelemetry(`127.0.0.1:${port}`, 'A119');
      expect(legacy.ssd_free_space_bytes).toBeNull();
      expect(seenCmds).not.toContain('9326');
      expect(seenCmds).not.toContain('9344');
      expect(seenCmds).not.toContain('9345');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('supports paged listing (cmd=9328) with fallback to XML (cmd=3015)', async () => {
    const http = await import('node:http');
    let supportPaged = true;
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const cmd = u.searchParams.get('cmd') ?? '';
      res.writeHead(200, { 'content-type': 'text/xml' });
      if (cmd === '9328') {
        if (!supportPaged) {
          res.end('<Function><Status>-1</Status></Function>');
          return;
        }
        if (u.searchParams.get('str') === 'querry') {
          res.end('<Function><Status>0</Status><Value>2</Value></Function>');
          return;
        }
        res.end(
          '<LIST>' +
            '<ALLFile><File><NAME>2026_0315_100000_0001F.MP4</NAME><FPATH>A:\\DCIM\\Movie\\2026_0315_100000_0001F.MP4</FPATH><SIZE>1234</SIZE><TIMECODE>0</TIMECODE><TIME>2026/03/15 10:00:00</TIME><ATTR>0</ATTR></File></ALLFile>' +
            '<ALLFile><File><NAME>2026_0315_100100_0002F.MP4</NAME><FPATH>A:\\DCIM\\Movie\\RO\\2026_0315_100100_0002F.MP4</FPATH><SIZE>5678</SIZE><TIMECODE>0</TIMECODE><TIME>2026/03/15 10:01:00</TIME><ATTR>33</ATTR></File></ALLFile>' +
            '</LIST>',
        );
        return;
      }
      if (cmd === '3015') {
        res.end(
          '<LIST><ALLFile><File><NAME>2026_0315_100200_0003F.MP4</NAME><FPATH>A:\\DCIM\\Movie\\2026_0315_100200_0003F.MP4</FPATH><SIZE>999</SIZE><TIMECODE>0</TIMECODE><TIME>2026/03/15 10:02:00</TIME><ATTR>0</ATTR></File></ALLFile></LIST>',
        );
        return;
      }
      res.end('<Function><Status>0</Status></Function>');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const port = (srv.address() as { port: number }).port;
      const novatek = new NovatekService(new CameraConnectionCoordinator());
      expect(parsePagedFileCount({ Status: '0', Value: '12' })).toBe(12);
      expect(parsePagedFileCount({ Status: '-1', Value: '12' })).toBeNull();

      const paged = await novatek.listRecordings(`127.0.0.1:${port}`, { useHtml: false, mode: 'paged' });
      expect(paged.map((r) => r.name)).toEqual(['2026_0315_100000_0001F.MP4', '2026_0315_100100_0002F.MP4']);
      expect(paged[1].isRo).toBe(true);

      supportPaged = false;
      const fallback = await novatek.listRecordings(`127.0.0.1:${port}`, { useHtml: false, mode: 'paged' });
      expect(fallback.map((r) => r.name)).toEqual(['2026_0315_100200_0003F.MP4']);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('guards SSD storage switching (cmd=9327) and restores recording state', async () => {
    const http = await import('node:http');
    const seq: string[] = [];
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const cmd = u.searchParams.get('cmd') ?? '';
      const par = u.searchParams.get('par') ?? '';
      seq.push(`${cmd}:${par}`);
      res.writeHead(200, { 'content-type': 'text/xml' });
      if (cmd === '3014') res.end('<Function><Cmd>2001</Cmd><Status>1</Status></Function>');
      else res.end('<Function><Status>0</Status></Function>');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const port = (srv.address() as { port: number }).port;
      const coord = new CameraConnectionCoordinator();
      const novatek = new NovatekService(coord);

      await novatek.withStorageSource(`127.0.0.1:${port}`, 'ssd', async () => {
        seq.push('WORK');
      });
      expect(seq).toEqual(['3014:', '3001:2', '9327:1', 'WORK', '9327:0', '3001:1', '2001:1']);

      await expect(
        coord.runDownload(`127.0.0.1:${port}`, () =>
          novatek.withStorageSource(`127.0.0.1:${port}`, 'ssd', async () => undefined),
        ),
      ).rejects.toThrow(StorageSwitchBusyError);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('validates remote thumbnail JPEG magic (cmd=4001/4002), falls back, and trips circuit breaker', async () => {
    const http = await import('node:http');
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    let hits = 0;
    let mode: '4002' | 'bad' = '4002';
    const srv = http.createServer((req, res) => {
      hits += 1;
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const cmd = u.searchParams.get('cmd');
      if (mode === '4002' && cmd === '4002') {
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        res.end(fakeJpg);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/xml' });
      res.end('<Function><Status>-1</Status></Function>');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const port = (srv.address() as { port: number }).port;
      const novatek = new NovatekService(new CameraConnectionCoordinator());
      expect(toCameraWindowsPath('/DCIM/Movie/clip.mp4')).toBe('A:\\DCIM\\MOVIE\\CLIP.MP4');
      expect(isValidJpegBuffer(fakeJpg)).toBe(true);
      expect(isValidJpegBuffer(Buffer.from('<xml/>'))).toBe(false);

      const ok = await novatek.fetchRemoteThumbnail(`127.0.0.1:${port}`, '/DCIM/Movie/a.mp4');
      expect(ok).toEqual(fakeJpg);

      mode = 'bad';
      expect(await novatek.fetchRemoteThumbnail(`127.0.0.1:${port}`, '/DCIM/Movie/b.mp4')).toBeNull();
      expect(await novatek.fetchRemoteThumbnail(`127.0.0.1:${port}`, '/DCIM/Movie/c.mp4')).toBeNull();
      expect(await novatek.fetchRemoteThumbnail(`127.0.0.1:${port}`, '/DCIM/Movie/d.mp4')).toBeNull();
      const hitsBeforeBreaker = hits;
      expect(await novatek.fetchRemoteThumbnail(`127.0.0.1:${port}`, '/DCIM/Movie/e.mp4')).toBeNull();
      expect(hits).toBe(hitsBeforeBreaker);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('handles recording toggle (2001), clock sync (3005/3006 fallback), Auto-HDR (8251/8252), and watermarks (8218/8228/8219/8229)', async () => {
    const http = await import('node:http');
    let recState = 0;
    let dateAttempts = 0;
    let usedDate = '';
    let hdrStart = '18:00:00';
    let hdrEnd = '07:00:00';
    let plate = 'OLDPLATE';
    let custom = 'OLDTEXT';

    const handlers: Record<string, (u: URL) => string> = {
      '3012': () => '<Function><String>A329S_V1.0_20260101</String></Function>',
      '3014': () => `<Function><Cmd>2001</Cmd><Status>${recState}</Status></Function>`,
      '2001': (u) => { recState = Number(u.searchParams.get('par') ?? 0); return '<Function><Status>0</Status></Function>'; },
      '3005': (u) => {
        dateAttempts += 1;
        usedDate = u.searchParams.get('str') ?? '';
        // Reject YYYY-MM-DD on first call to exercise YY-MM-DD fallback
        return dateAttempts === 1 ? '<Function><Status>-1</Status></Function>' : '<Function><Status>0</Status></Function>';
      },
      '8252': () => `<Function><Status>0</Status><Start>${hdrStart}</Start><End>${hdrEnd}</End></Function>`,
      '8251': (u) => {
        const [s, e] = (u.searchParams.get('str') ?? '').split('-');
        if (s && e) { hdrStart = s; hdrEnd = e; }
        return '<Function><Status>0</Status></Function>';
      },
      '8228': () => `<Function><Status>0</Status><String>${plate}</String></Function>`,
      '8218': (u) => { plate = u.searchParams.get('str') ?? ''; return '<Function><Status>0</Status></Function>'; },
      '8229': () => `<Function><Status>0</Status><String>${custom}</String></Function>`,
      '8219': (u) => { custom = u.searchParams.get('str') ?? ''; return '<Function><Status>0</Status></Function>'; },
    };
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const cmd = u.searchParams.get('cmd') ?? '';
      res.writeHead(200, { 'content-type': 'text/xml' });
      res.end((handlers[cmd]?.(u)) ?? '<Function><Status>0</Status></Function>');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const port = (srv.address() as { port: number }).port;
      const addr = `127.0.0.1:${port}`;
      const novatek = new NovatekService(new CameraConnectionCoordinator());

      expect(normalizeHdrTime('19:30')).toBe('19:30:00');
      expect(normalizeHdrTime('25:00')).toBeNull();
      expect(parseHdrSchedule({ Status: '0', Start: '18:00:00', End: '06:30:00' })).toEqual({ start: '18:00:00', end: '06:30:00' });
      expect(() => sanitizeWatermarkText('BAD<TAG>', 16)).toThrow();
      expect(formatClockStrings(new Date(2026, 2, 16, 9, 5, 3))).toEqual({
        yyyyMmDd: '2026-03-16',
        yyMmDd: '26-03-16',
        hhMmSs: '09:05:03',
      });

      const rec = await novatek.setRecording(addr, true);
      expect(rec.ok).toBe(true);
      expect(rec.verified).toBe(true);
      expect(rec.recording).toBe(1);

      const clk = await novatek.syncClock(addr, new Date(2026, 2, 16, 9, 5, 3));
      expect(clk.ok).toBe(true);
      expect(dateAttempts).toBe(2);
      expect(usedDate).toBe('26-03-16');
      expect(clk.date).toBe('26-03-16');

      const hdr = await novatek.setHdrSchedule(addr, '19:15', '06:45');
      expect(hdr.ok).toBe(true);
      expect(hdr.verified).toBe(true);
      expect(hdr.start).toBe('19:15:00');
      expect(hdr.end).toBe('06:45:00');

      const wm = await novatek.setWatermarks(addr, { plate: 'TEST99', custom: 'FRONT CAM' });
      expect(wm.ok).toBe(true);
      expect(wm.watermarks.plate).toBe('TEST99');
      expect(wm.watermarks.custom).toBe('FRONT CAM');

      await expect(novatek.setWatermarks(addr, { plate: '<script>' })).rejects.toThrow(CameraValidationError);
      await expect(novatek.setHdrSchedule(addr, '99:99', '06:00')).rejects.toThrow(CameraValidationError);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('tracks cached SD media usage in HubService and enriches /api/camera/info capacity fields', async () => {
    const hub = new HubService({ passwordRequired: false, validateSession: () => true } as unknown as AuthService);
    hub.recordSdUsage('http://192.168.1.254/', 55_000_000_000, 120);
    expect(hub.getSdUsage('192.168.1.254')).toMatchObject({ usedBytes: 55_000_000_000, fileCount: 120 });

    hub.adjustSdUsage('192.168.1.254', -5_000_000_000);
    expect(hub.getSdUsage('192.168.1.254')?.usedBytes).toBe(50_000_000_000);

    hub.adjustSdUsage('192.168.1.254', -99_000_000_000);
    expect(hub.getSdUsage('192.168.1.254')?.usedBytes).toBe(0);

    hub.recordSdUsage('192.168.1.254', 50_000_000_000, 100);
    const fakeSettings = {
      get: () => ({ ADDRESS: '192.168.1.254', ADDRESS_FALLBACK: '', LOCATIONS: [] }),
    } as unknown as SettingsService;
    const fakeNovatek = {
      readInfo: async () => ({
        firmware: 'VIOFO_A329S_V1.2',
        firmware_parts: { version: 'V1.2', date: null, extra: [] },
        free_space_bytes: 69_000_000_000,
        card_status: 1,
        card_status_label: 'inserted',
        sensors: null,
        camera_tag: 'F+R+T',
        model: 'A329S',
      }),
    } as unknown as NovatekService;
    const controller = new NovatekController(fakeSettings, hub, new CameraConnectionCoordinator(), fakeNovatek);
    const info = await controller.getInfo();
    expect(info.sd_used_bytes).toBe(50_000_000_000);
    expect(info.sd_total_bytes).toBe(119_000_000_000);
    expect(info.sd_nominal_bytes).toBe(128_000_000_000);
    expect(typeof info.sd_used_sampled_at).toBe('number');
    hub.onModuleDestroy();
  });

  it('formats cmd=4003 drive paths with unencoded colon and guards verified/unverified deletes', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const http = await import('node:http');

    expect(toCameraDrivePath('/DCIM/Movie/2026_0315_120000_0001F.MP4')).toBe('A:\\DCIM\\Movie\\2026_0315_120000_0001F.MP4');
    expect(toCameraDrivePath('A:\\DCIM\\Movie\\RO\\2026_0315_120000_0002F.MP4')).toBe('A:\\DCIM\\Movie\\RO\\2026_0315_120000_0002F.MP4');
    expect(toCameraDrivePath('b:/DCIM/Movie/2026_0315_120000_0003F.MP4')).toBe('B:\\DCIM\\Movie\\2026_0315_120000_0003F.MP4');
    expect(cameraPathBasename('A:\\DCIM\\Movie\\RO\\2026_0315_120000_0002F.MP4')).toBe('2026_0315_120000_0002F.MP4');
    expect(cameraPathBasename('/DCIM/Movie/clip.MP4/')).toBe('clip.MP4');

    const rawUrls: string[] = [];
    const srv = http.createServer((req, res) => {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'content-length': '5' });
        res.end();
        return;
      }
      rawUrls.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'text/xml' });
      res.end('<Function><Cmd>4003</Cmd><Status>0</Status></Function>');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'viofosync-del-'));
    try {
      const port = (srv.address() as { port: number }).port;
      const addr = `127.0.0.1:${port}`;
      const novatek = new NovatekService(new CameraConnectionCoordinator());
      const localFile = path.join(tmpDir, '2026_0315_120000_0001F.MP4');
      fs.writeFileSync(localFile, Buffer.from('12345'));

      // Verified delete sends A:%5CDCIM%5CMovie%5C... with unencoded colon
      expect(
        await novatek.deleteRemoteVerified(addr, '/DCIM/Movie/2026_0315_120000_0001F.MP4', localFile, {
          roAllowed: false,
          expectedFilename: '2026_0315_120000_0001F.MP4',
        }),
      ).toBe(true);
      expect(rawUrls[0]).toBe('/?custom=1&cmd=4003&str=A:%5CDCIM%5CMovie%5C2026_0315_120000_0001F.MP4');

      // Unverified delete guards
      await expect(
        novatek.deleteRemoteUnverified(addr, '/DCIM/Movie/2026_0315_120000_0001F.MP4', {
          roAllowed: false,
          userConfirmed: false,
        }),
      ).rejects.toThrow(DestructiveCommandError);
      await expect(
        novatek.deleteRemoteUnverified(addr, '/DCIM/Movie/RO/2026_0315_120000_0002F.MP4', {
          roAllowed: false,
          userConfirmed: true,
        }),
      ).rejects.toThrow(DestructiveCommandError);
      await expect(
        novatek.deleteRemoteUnverified(addr, '/import/2026_0315_120000_0001F.MP4', {
          roAllowed: true,
          userConfirmed: true,
        }),
      ).rejects.toThrow(CameraValidationError);
      await expect(
        novatek.deleteRemoteUnverified(addr, '/DCIM/Movie/wrong.MP4', {
          roAllowed: true,
          userConfirmed: true,
          expectedFilename: '2026_0315_120000_0001F.MP4',
        }),
      ).rejects.toThrow(CameraValidationError);

      expect(
        await novatek.deleteRemoteUnverified(addr, '/DCIM/Movie/RO/2026_0315_120000_0002F.MP4', {
          roAllowed: true,
          userConfirmed: true,
          expectedFilename: '2026_0315_120000_0002F.MP4',
        }),
      ).toBe(true);
      expect(rawUrls[1]).toBe('/?custom=1&cmd=4003&str=A:%5CDCIM%5CMovie%5CRO%5C2026_0315_120000_0002F.MP4');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
