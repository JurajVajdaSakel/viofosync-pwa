import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

function findFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return 'ffmpeg';
  } catch {
    return null;
  }
}

function generateSyntheticClip(ffmpeg, outPath, size, durationS = 4) {
  if (fs.existsSync(outPath)) return false;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-loglevel', 'error',
      '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=15`,
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000',
      '-t', String(durationS),
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '64k',
      '-movflags', '+faststart',
      outPath,
    ],
    { stdio: 'inherit' },
  );
  return true;
}

function buildGpxTrack(startIso, includeBrakeAnomaly) {
  const startMs = Date.parse(startIso);
  const speeds = includeBrakeAnomaly
    ? [12, 14, 16, 18, 20, 22, 22, 14, 9, 8, 10, 13, 15, 16, 15]
    : [11, 13, 14, 15, 16, 16, 15, 14, 13, 12, 12, 13, 14, 14, 13];
  const points = speeds.map((spd, i) => {
    const lat = (43.651 + i * 0.00035).toFixed(6);
    const lon = (-79.386 + i * 0.00045).toFixed(6);
    const time = new Date(startMs + i * 1000).toISOString();
    return `      <trkpt lat="${lat}" lon="${lon}"><ele>92</ele><time>${time}</time><speed>${spd.toFixed(2)}</speed></trkpt>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="ViofoSync Local Seeder">',
    '  <trk><name>Local Demo Drive</name><trkseg>',
    ...points,
    '  </trkseg></trk>',
    '</gpx>',
  ].join('\n');
}

function seedMediaFiles(ffmpeg, recDir, sdDir) {
  const specs = [
    { out: path.join(recDir, '2026-03-15', '2026_0315_142000_000001F.MP4'), size: '1280x720' },
    { out: path.join(recDir, '2026-03-15', '2026_0315_142000_000001R.MP4'), size: '960x540' },
    { out: path.join(recDir, '2026-03-15', '2026_0315_142000_000001T.MP4'), size: '960x540' },
    { out: path.join(recDir, '2026-03-15', '2026_0315_142100_000002F.MP4'), size: '1280x720' },
    { out: path.join(recDir, '2026-03-15', '2026_0315_142100_000002R.MP4'), size: '960x540' },
    { out: path.join(recDir, '2026-03-15', '2026_0315_142100_000002T.MP4'), size: '960x540' },
    { out: path.join(recDir, '2026-03-15', 'RO', '2026_0315_142200_000003F.MP4'), size: '1280x720' },
    { out: path.join(recDir, '2026-03-15', 'RO', '2026_0315_142200_000003R.MP4'), size: '960x540' },
    { out: path.join(sdDir, 'Movie', '2026_0316_091500_000010F.MP4'), size: '1280x720' },
    { out: path.join(sdDir, 'Movie', '2026_0316_091500_000010R.MP4'), size: '960x540' },
  ];
  let created = 0;
  for (const s of specs) {
    if (generateSyntheticClip(ffmpeg, s.out, s.size)) created += 1;
  }
  const gpx1 = path.join(recDir, '2026-03-15', '2026_0315_142000_000001F.MP4.gpx');
  const gpx2 = path.join(recDir, '2026-03-15', '2026_0315_142100_000002F.MP4.gpx');
  if (!fs.existsSync(gpx1)) fs.writeFileSync(gpx1, buildGpxTrack('2026-03-15T14:20:00Z', true));
  if (!fs.existsSync(gpx2)) fs.writeFileSync(gpx2, buildGpxTrack('2026-03-15T14:21:00Z', false));
  return created;
}

function writeLocalConfig(configDir, mockCameraPort, password, noAuth) {
  const cfgPath = path.join(configDir, 'config.json');
  if (fs.existsSync(cfgPath)) return false;
  const apiRequire = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const bcrypt = apiRequire('bcryptjs');
  const cfg = {
    INSTANCE_NAME: 'ViofoSync Local',
    ADDRESS: `127.0.0.1:${mockCameraPort}`,
    WEB_PASSWORD_HASH: noAuth ? '' : bcrypt.hashSync(password, 10),
    GROUPING: 'daily',
    LOCATIONS: [
      {
        name: 'Home',
        lat: 43.6532,
        lon: -79.3832,
        radius_m: 60,
        exclude_recordings: false,
        is_home: true,
      },
    ],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  return true;
}

export function ensureSandboxDirs(baseDir) {
  const configDir = path.join(baseDir, 'config');
  const recordingsDir = path.join(baseDir, 'recordings');
  const sdDir = path.join(baseDir, 'camera-sd');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(recordingsDir, { recursive: true });
  fs.mkdirSync(path.join(sdDir, 'Movie', 'RO'), { recursive: true });
  return { configDir, recordingsDir, sdDir };
}

export function attachShutdownHandlers(children, mock) {
  const shutdown = async () => {
    for (const proc of children) {
      if (proc && !proc.killed) proc.kill('SIGTERM');
    }
    if (mock) await mock.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  return shutdown;
}

/**
 * Seeds a local ViofoSync sandbox with synthetic 3CH MP4/GPX clips and config.
 */
export function seedLocalSandbox({
  baseDir,
  mockCameraPort = 9191,
  password = 'viofosync',
  noAuth = false,
}) {
  const { configDir, recordingsDir, sdDir } = ensureSandboxDirs(baseDir);

  const ffmpeg = findFfmpeg();
  const createdClips = ffmpeg ? seedMediaFiles(ffmpeg, recordingsDir, sdDir) : 0;
  const wroteConfig = writeLocalConfig(configDir, mockCameraPort, password, noAuth);
  if (!ffmpeg) {
    console.warn('[local-seed] ffmpeg not found — skipped synthetic MP4 generation.');
  }
  return { configDir, recordingsDir, sdDir, createdClips, wroteConfig };
}
