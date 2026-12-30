import fs from 'node:fs';
import type { FastifyReply, FastifyRequest } from 'fastify';

export interface ByteRangeOptions {
  mime: string;
  filename: string;
  inline: boolean;
  cacheControl?: string;
  extraHeaders?: Record<string, string>;
}

export function parseByteRange(
  header: string | undefined,
  fileSize: number,
): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!m) return null;
  const [, startStr, endStr] = m;
  if (startStr === '' && endStr === '') return 'unsatisfiable';
  let start: number;
  let end: number;
  if (startStr === '') {
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'unsatisfiable';
    start = Math.max(0, fileSize - suffix);
    end = fileSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? fileSize - 1 : Number(endStr);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
    return 'unsatisfiable';
  }
  return { start, end: Math.min(end, fileSize - 1) };
}

export async function streamFileWithByteRange(
  req: FastifyRequest,
  reply: FastifyReply,
  targetPath: string,
  opts: ByteRangeOptions,
) {
  const total = (await fs.promises.stat(targetPath)).size;
  reply.header('Accept-Ranges', 'bytes');
  reply.header('Content-Type', opts.mime);
  reply.header('Cache-Control', opts.cacheControl ?? 'private, max-age=3600');
  if (opts.extraHeaders) {
    for (const [k, v] of Object.entries(opts.extraHeaders)) reply.header(k, v);
  }
  reply.header(
    'Content-Disposition',
    `${opts.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(opts.filename)}`,
  );

  const parsed = parseByteRange(req.headers.range, total);
  if (parsed === 'unsatisfiable') {
    reply.code(416);
    reply.header('Content-Range', `bytes */${total}`);
    return reply.send();
  }

  const start = parsed ? parsed.start : 0;
  const end = parsed ? parsed.end : Math.max(0, total - 1);
  const stream = fs.createReadStream(targetPath, { start, end });
  reply.raw.once('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.on('error', () => {
    if (!reply.raw.writableEnded) reply.raw.destroy();
  });
  reply.code(parsed ? 206 : 200);
  if (parsed) reply.header('Content-Range', `bytes ${start}-${end}/${total}`);
  reply.header('Content-Length', total === 0 ? 0 : end - start + 1);
  return reply.send(stream);
}
