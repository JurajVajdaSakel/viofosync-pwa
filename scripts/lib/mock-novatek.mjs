import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const DEFAULT_STATUS_MAP = {
  2001: 0, // record state: stopped
  2002: 1, // audio recording on
  2003: 1, // loop recording
  2005: 0, // HDR off
  2007: 1, // motion detection
  3007: 0, // parking mode off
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

function handleFileListXml(sdDir) {
  const files = scanSdFiles(sdDir);
  const items = files
    .map(
      (f) =>
        `<ALLFile><File><NAME>${f.name}</NAME><FPATH>${f.fpath}</FPATH><SIZE>${f.size}</SIZE><TIMECODE>0</TIMECODE><TIME>2026/03/16 09:15:00</TIME><ATTR>${f.attr}</ATTR></File></ALLFile>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" ?>\n<LIST>${items}</LIST>`;
}

function handleCmd(params, state) {
  const cmd = Number(params.get('cmd'));
  if (cmd === 3012) return cmdReply(3012, '<String>VIOFO_A329S_V1.2_20260301</String>');
  if (cmd === 3017) return cmdReply(3017, '<Value>68719476736</Value>');
  if (cmd === 3024) return cmdReply(3024, '<Value>1</Value>');
  if (cmd === 8260) {
    return cmdReply(
      8260,
      '<FrontSensor>IMX678</FrontSensor><RearSensor>IMX675</RearSensor><TelephotoSensor>IMX675</TelephotoSensor><Total>3</Total>',
    );
  }
  if (cmd === 3014) {
    const pairs = Object.entries(state.status)
      .map(([k, v]) => `<Cmd>${k}</Cmd><Status>${v}</Status>`)
      .join('');
    return xmlWrap(pairs);
  }
  if (cmd === 8058) {
    const sats = SATELLITES.map(([num, snr]) => `<SAT><SatNum>${num}</SatNum><SNR>${snr}</SNR></SAT>`).join('');
    const ts = Math.floor(Date.now() / 1000);
    return cmdReply(8058, `<lat>43.6532</lat><lng>-79.3832</lng><alt>94</alt><spd>42</spd><timestamp>${ts}</timestamp>${sats}`);
  }
  if (cmd === 9350 || cmd === 9355) return handleGeofenceCmd(params, state.zones);
  if (cmd === 3015) return handleFileListXml(state.sdDir);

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
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${host}:${port}`);
    if (url.searchParams.has('cmd')) {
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
