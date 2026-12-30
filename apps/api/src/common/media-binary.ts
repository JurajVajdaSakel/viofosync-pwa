import fs from 'node:fs';
import path from 'node:path';

export function resolveMediaBinary(name: 'ffmpeg' | 'ffprobe'): string | null {
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const candidates = [
    ...pathDirs.map((d) => path.join(d, name)),
    `/usr/local/bin/${name}`,
    `/opt/homebrew/bin/${name}`,
    `/usr/lib/jellyfin-ffmpeg/${name}`,
  ];
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK);
      return c;
    } catch {
      // Keep checking
    }
  }
  return null;
}
