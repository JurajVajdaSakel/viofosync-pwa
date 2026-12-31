import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const DEFAULT_STATUS_MAP = {
  2001: 0, // record state: stopped
  2002: 1, // audio recording on
  2003: 1, // loop recording
  2005: 0, // HDR off
  2007: 1, // motion detection
  3007: 0, // auto power off disabled
  8201: 2, // Wi-Fi band: 5 GHz
  8202: 0, // video source: front camera
  9001: 1, // GPS on
  9007: 0, // bitrate standard
  9211: 1, // voice notification
};

const DEFAULT_ZONES = [
  { enabled: 1, lat: 43.6532, lon: -79.3832, radius: 50 },
  { enabled: 0, lat: 0, lon: 0, radius: 0 },
  { enabled: 0, lat: 0, lon: 0, radius: 0 },
];

const SATELLITES = [
  [1, 32],
  [5, 29],
  [12, 35],
  [17, 24],
  [24, 30],
  [31, 18],
];

function xmlWrap(body) {
  return `<?xml version="1.0" encoding="UTF-8" ?>\n<Function>${body}</Function>`;
}

function cmdReply(cmd, inner) {
  return xmlWrap(`<Cmd>${cmd}</Cmd><Status>0</Status>${inner}`);
}

function scanSdFiles(sdDir) {
  if (!sdDir || !fs.existsSync(sdDir)) return [];
  const folders = [
    { rel: 'Movie', attr: 0 },
    { rel: 'Movie/RO', attr: 33 },
  ];
  const out = [];
  for (const folder of folders) {
    const abs = path.join(sdDir, folder.rel);
    if (!fs.existsSync(abs)) continue;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toUpperCase().endsWith('.MP4')) continue;
      const fullPath = path.join(abs, entry.name);
      const size = fs.statSync(fullPath).size;
      out.push({
        name: entry.name,
        fpath: `A:\\DCIM\\${folder.rel.replaceAll('/', '\\')}\\${entry.name}`,
        webPath: `/DCIM/${folder.rel}/${entry.name}`,
        fullPath,
        size,
        attr: folder.attr,
      });
    }
  }
  return out;
}

function formatGeofenceXml(zones) {
  const parts = zones.map(
    (z, idx) =>
      `<Zone${idx + 1}>${z.enabled}</Zone${idx + 1}><GPS${idx + 1}>${z.lat},${z.lon},${z.radius}</GPS${idx + 1}>`,
  );
  return cmdReply(9350, parts.join(''));
}

function handleGeofenceCmd(params, zones) {
  const action = params.get('str');
  const idx = Number(params.get('zone') ?? -1);
  if (idx >= 0 && idx < zones.length) {
    if (action === 'on' || action === 'off') {
      zones[idx].enabled = action === 'on' ? 1 : 0;
    } else if (action === 'update') {
      zones[idx].enabled = 1;
      zones[idx].lat = 43.6532;
      zones[idx].lon = -79.3832;
      zones[idx].radius = Number(params.get('range') ?? 50);
    }
  }
  return formatGeofenceXml(zones);
}

const MINIMAL_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

function handleFileListXml(sdDir, start, end) {
  const files = scanSdFiles(sdDir);
  const sliced = start !== undefined && end !== undefined ? files.slice(start, end + 1) : files;
  const items = sliced
    .map(
      (f) =>
        `<ALLFile><File><NAME>${f.name}</NAME><FPATH>${f.fpath}</FPATH><SIZE>${f.size}</SIZE><TIMECODE>0</TIMECODE><TIME>2026/03/16 09:15:00</TIME><ATTR>${f.attr}</ATTR></File></ALLFile>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" ?>\n<LIST>${items}</LIST>`;
}

function handlePagedFileList(params, state) {
  const action = params.get('str');
  if (action === 'querry') {
    const count = scanSdFiles(state.sdDir).length;
    return cmdReply(9328, `<Value>${count}</Value>`);
  }
  if (action === 'list') {
    const start = Number(params.get('start') ?? 0);
    const end = Number(params.get('end') ?? 99);
    return handleFileListXml(state.sdDir, start, end);
  }
  return handleFileListXml(state.sdDir);
}

function findMockFileByStr(sdDir, rawStr) {
  const norm = String(rawStr ?? '').replace(/\\/g, '/').toUpperCase();
  return scanSdFiles(sdDir).find((f) => f.fpath.replace(/\\/g, '/').toUpperCase() === norm || norm.endsWith(f.name.toUpperCase()));
}

const SIMPLE_CMD_HANDLERS = {
  3012: () => cmdReply(3012, '<String>VIOFO_A329S_V1.2_20260301</String>'),
  3016: () => cmdReply(3016, ''),
  3017: () => cmdReply(3017, '<Value>68719476736</Value>'),
  3024: () => cmdReply(3024, '<Value>1</Value>'),
  2015: () => cmdReply(2015, ''),
  2016: (_params, state) => cmdReply(2016, `<Value>${state.status[2001] === 1 ? 42 : 0}</Value>`),
  2017: () => cmdReply(2017, ''),
  2019: () => cmdReply(2019, '<MovieLiveViewLink>rtsp://127.0.0.1/xxxx.mov</MovieLiveViewLink>'),
  9326: () => cmdReply(9326, '<Value>256000000000</Value>'),
  9327: (params, state) => {
    state.storageTarget = Number(params.get('par') ?? 0);
    return cmdReply(9327, `<Value>${state.storageTarget}</Value>`);
  },
  9328: (params, state) => handlePagedFileList(params, state),
  3001: (params, state) => {
    state.mode = Number(params.get('par') ?? 1);
    return cmdReply(3001, '');
  },
  3005: (params, state) => {
    state.clockDate = params.get('str') ?? state.clockDate;
    return cmdReply(3005, '');
  },
  3006: (params, state) => {
    state.clockTime = params.get('str') ?? state.clockTime;
    return cmdReply(3006, '');
  },
  8218: (params, state) => {
    state.plate = params.get('str') ?? '';
    return cmdReply(8218, '');
  },
  8219: (params, state) => {
    state.customText = params.get('str') ?? '';
    return cmdReply(8219, '');
  },
  8228: (_params, state) => cmdReply(8228, `<String>${state.plate}</String>`),
  8229: (_params, state) => cmdReply(8229, `<String>${state.customText}</String>`),
  8251: (params, state) => {
    const raw = params.get('str') ?? '';
    const [start, end] = raw.split('-');
    if (start && end) {
      state.hdrStart = start;
      state.hdrEnd = end;
    }
    return cmdReply(8251, '');
  },
  8252: (_params, state) => cmdReply(8252, `<Start>${state.hdrStart}</Start><End>${state.hdrEnd}</End>`),
  9344: (_params, state) => cmdReply(9344, `<Value>${state.voltageV}</Value>`),
  9345: (_params, state) => cmdReply(9345, `<Value>${state.accConnected ? 1 : 0}</Value>`),
  8260: () =>
    cmdReply(
      8260,
      '<FrontSensor>IMX678</FrontSensor><RearSensor>IMX675</RearSensor><TelephotoSensor>IMX675</TelephotoSensor><Total>3</Total>',
    ),
  3014: (_params, state) => {
    const pairs = Object.entries(state.status)
      .map(([k, v]) => `<Cmd>${k}</Cmd><Status>${v}</Status>`)
      .join('');
    return xmlWrap(pairs);
  },
  8058: () => {
    const sats = SATELLITES.map(([num, snr]) => `<SAT><SatNum>${num}</SatNum><SNR>${snr}</SNR></SAT>`).join('');
    const ts = Math.floor(Date.now() / 1000);
    return cmdReply(8058, `<lat>43.6532</lat><lng>-79.3832</lng><alt>94</alt><spd>42</spd><timestamp>${ts}</timestamp>${sats}`);
  },
  9350: (params, state) => handleGeofenceCmd(params, state.zones),
  9355: (params, state) => handleGeofenceCmd(params, state.zones),
  3015: (_params, state) => handleFileListXml(state.sdDir),
};

function handleCmd(params, state) {
  const cmd = Number(params.get('cmd'));
  const handler = SIMPLE_CMD_HANDLERS[cmd];
  if (handler) return handler(params, state);

  if (params.has('par') && Number.isFinite(cmd)) {
    state.status[cmd] = Number(params.get('par'));
  }
  return cmdReply(Number.isFinite(cmd) ? cmd : 0, '');
}

function sendHtmlListing(res, sdDir, dirPath) {
  const isRo = dirPath.endsWith('/RO');
  const rows = scanSdFiles(sdDir)
    .filter((f) => (isRo ? f.attr === 33 : f.attr === 0))
    .map((f) => `<a href="${f.webPath}"><b>${f.name}</b></a><td align=right> ${f.size} B<br>`)
    .join('\n');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<html><body>${rows}</body></html>`);
}

function streamSdFile(req, res, sdDir, pathname) {
  const rel = pathname.replace(/^\/DCIM\//, '');
  const resolved = path.resolve(sdDir, rel);
  if (!resolved.startsWith(path.resolve(sdDir) + path.sep) || !fs.existsSync(resolved)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const size = fs.statSync(resolved).size;
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d+)-(\d*)$/.exec(range);
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1),
    });
    fs.createReadStream(resolved, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': String(size) });
  fs.createReadStream(resolved).pipe(res);
}

/**
 * Starts a local HTTP mock emulating a Viofo A329S (F+R+T) Novatek dashcam.
 */
export async function startMockNovatekServer({ port = 9191, host = '127.0.0.1', sdDir = '' } = {}) {
  const state = {
    sdDir,
    status: { ...DEFAULT_STATUS_MAP },
    zones: DEFAULT_ZONES.map((z) => ({ ...z })),
    voltageV: 12.6,
    accConnected: true,
    mode: 1,
    storageTarget: 0,
    clockDate: '2026-03-16',
    clockTime: '09:15:00',
    plate: 'VIOFO123',
    customText: 'DEMO CAM',
    hdrStart: '18:00:00',
    hdrEnd: '07:00:00',
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${host}:${port}`);
    if (url.searchParams.has('cmd')) {
      const cmdNum = Number(url.searchParams.get('cmd'));
      if (cmdNum === 4001 || cmdNum === 4002) {
        const match = findMockFileByStr(sdDir, url.searchParams.get('str'));
        if (match) {
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': String(MINIMAL_JPEG.length) });
          res.end(MINIMAL_JPEG);
        } else {
          res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
          res.end(xmlWrap(`<Cmd>${cmdNum}</Cmd><Status>-1</Status>`));
        }
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
      res.end(handleCmd(url.searchParams, state));
      return;
    }
    if (url.pathname === '/DCIM/Movie' || url.pathname === '/DCIM/Movie/RO') {
      sendHtmlListing(res, sdDir, url.pathname);
      return;
    }
    if (url.pathname.startsWith('/DCIM/') && url.pathname.toUpperCase().endsWith('.MP4')) {
      streamSdFile(req, res, sdDir, url.pathname);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
