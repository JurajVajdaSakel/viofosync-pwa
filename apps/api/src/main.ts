import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { ArgumentsHost, Catch, ExceptionFilter, NotFoundException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppModule } from './app.module.js';
import { SettingsService } from './config/settings.service.js';
import { HubService } from './hub/hub.service.js';

const STATIC_EXT_RE = /\.(?:js|mjs|cjs|css|map|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|json|webmanifest|mp4|zip)$/i;

@Catch(NotFoundException)
class SpaNotFoundFilter implements ExceptionFilter {
  constructor(private readonly indexHtml: string) {}

  catch(exception: NotFoundException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<FastifyRequest>();
    const reply = ctx.getResponse<FastifyReply>();
    const urlPath = (req.url ?? '/').split('?')[0];
    const method = (req.method ?? 'GET').toUpperCase();
    if (urlPath.startsWith('/api/') || (method !== 'GET' && method !== 'HEAD') || STATIC_EXT_RE.test(urlPath)) {
      return reply.code(404).send(exception.getResponse());
    }
    reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
    reply.type('text/html; charset=utf-8');
    return reply.send(this.indexHtml);
  }
}

const NO_CACHE_FILES = new Set(['index.html', 'ngsw.json', 'ngsw-worker.js', 'manifest.webmanifest']);

function resolveWebDist(): string | null {
  if (process.env.WEB_DIST_DIR && fs.existsSync(process.env.WEB_DIST_DIR)) {
    return process.env.WEB_DIST_DIR;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../web/dist/web/browser'),
    path.resolve(here, '../../../apps/web/dist/web/browser'),
    path.resolve('/app/apps/web/dist/web/browser'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'index.html'))) return c;
  }
  return null;
}

export async function createApp(): Promise<NestFastifyApplication> {
  const trustProxy = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
  const adapter = new FastifyAdapter({
    bodyLimit: 10 * 1024 * 1024,
    trustProxy,
  });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    logger: ['error', 'warn', 'log'],
  });

  const fastify = app.getHttpAdapter().getInstance();
  await fastify.register(cookie as never);
  await fastify.register(multipart as never);

  // Stream raw MP4 uploads directly without buffering into JSON or failing 415
  fastify.addContentTypeParser(
    ['application/octet-stream', 'video/mp4'],
    (_req, payload, done) => {
      done(null, payload);
    },
  );

  const hub = app.get(HubService);
  hub.attachToServer(fastify.server);

  const webDist = resolveWebDist();
  if (webDist) {
    await fastify.register(fastifyStatic as never, {
      root: webDist,
      prefix: '/',
      wildcard: false,
      setHeaders: (res: { header?: (k: string, v: string) => void; setHeader?: (k: string, v: string) => void }, filePath: string) => {
        const base = path.basename(filePath);
        if (NO_CACHE_FILES.has(base)) {
          if (typeof res.header === 'function') {
            res.header('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (typeof res.setHeader === 'function') {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        }
      },
    });

    const indexFile = path.join(webDist, 'index.html');
    if (fs.existsSync(indexFile)) {
      app.useGlobalFilters(new SpaNotFoundFilter(fs.readFileSync(indexFile, 'utf8')));
    }
  }

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const app = await createApp();
  const settings = app.get(SettingsService);
  const snap = settings.get();
  const host = process.env.WEB_HOST || snap.WEB_HOST || '0.0.0.0';
  const port = Number(process.env.WEB_PORT || snap.WEB_PORT || 8080);

  app.enableShutdownHooks();
  await app.listen(port, host);
  console.log(`ViofoSync v3 API listening on http://${host}:${port}`);
}
