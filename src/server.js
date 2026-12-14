// AU Saathi - HTTP server.
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import config, { ROOT } from './config.js';
import { getDb, closeDb } from './db.js';
import { buildIndex, indexStats } from './index/store.js';
import { crawlEvents, startScheduler } from './crawl/pipeline.js';
import { clearAnswerCache } from './answer/engine.js';
import publicRoutes from './api/public.js';
import adminRoutes, { embedInBackground } from './api/admin.js';
import { openapi } from './api/openapi.js';
import { metrics, purgeOld } from './ops/metrics.js';
import { llmHealth } from './answer/llm.js';

export async function buildServer() {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL || (config.env === 'test' ? 'warn' : 'info'), redact: ['req.headers.authorization', 'req.body.question'] },
    trustProxy: true,            // behind ALB / CloudFront
    bodyLimit: 32 * 1024,        // a chat turn is tiny; reject anything large
    requestTimeout: 30_000,
    disableRequestLogging: config.env !== 'dev' || process.env.LOG_LEVEL === 'error',
    ajv: { customOptions: { removeAdditional: false, coerceTypes: true } },
  });

  // ---- CORS allow-list + security headers ----------------------------------
  const allowAll = config.allowedOrigins.includes('*');
  app.decorate('corsAllowed', (origin) => allowAll || config.allowedOrigins.includes(origin));
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && app.corsAllowed(origin)) {
      reply.header('access-control-allow-origin', origin).header('vary', 'Origin');
      if (req.method === 'OPTIONS') {
        return reply.header('access-control-allow-methods', 'GET,POST,PUT,OPTIONS').header('access-control-allow-headers', 'content-type,authorization,x-admin-actor').header('access-control-max-age', '600').code(204).send();
      }
    } else if (origin && req.method === 'OPTIONS') return reply.code(403).send();
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'strict-origin-when-cross-origin').header('x-frame-options', 'SAMEORIGIN')
      .header('permissions-policy', 'microphone=(self), camera=(), geolocation=()').header('cross-origin-resource-policy', 'cross-origin');
    if (req.url.startsWith('/v1/') && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
  });
  app.addHook('onResponse', async (req, reply) => metrics.http(reply.statusCode));

  app.setErrorHandler((err, req, reply) => {
    if (err.validation) return reply.code(400).send({ error: 'invalid_request', message: err.message });
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ err }, 'unhandled error');
    reply.code(status).send({ error: status === 500 ? 'internal' : 'request_failed', message: status === 500 ? 'Something went wrong.' : err.message });
  });

  await app.register(publicRoutes);
  await app.register(adminRoutes, { prefix: '/v1/admin' });

  // ---- API documentation ---------------------------------------------------
  app.get('/openapi.json', async () => openapi());

  // ---- static assets: widget bundle, demo host page, admin console, docs ---
  await app.register(fastifyStatic, { root: join(ROOT, 'web'), prefix: '/', index: ['index.html'], cacheControl: false, setHeaders: (res) => res.setHeader('cache-control', 'no-cache') });
  const widgetPath = join(ROOT, 'widget', 'dist', 'saathi.js');
  app.get('/widget/v1/saathi.js', async (req, reply) => {
    if (!existsSync(widgetPath)) return reply.code(404).send({ error: 'widget_not_built', message: 'Run: npm run build:widget' });
    // versioned URL -> safe to cache at the CDN; short TTL here so a rollback propagates in minutes
    return reply.type('application/javascript; charset=utf-8').header('cache-control', 'public, max-age=300').send(readFileSync(widgetPath));
  });

  return app;
}

async function main() {
  getDb();
  buildIndex();
  const app = await buildServer();

  // A finished crawl (or a rollback) swaps the in-memory index without downtime.
  crawlEvents.on('activated', ({ snapshotId }) => {
    const idx = buildIndex(snapshotId);
    clearAnswerCache();
    app.log.info({ snapshotId, chunks: idx.chunks.length }, 'index activated');
    embedInBackground(app.log);
  });
  crawlEvents.on('log', (e) => app.log[e.level === 'error' ? 'error' : 'warn']({ crawl: e }, 'crawl event'));

  await app.listen({ port: config.port, host: config.host });
  const idx = indexStats(); const llm = llmHealth();
  app.log.info({ env: config.env, index: { pages: idx.pages, chunks: idx.chunks, dense: idx.dense }, model: llm.provider }, 'AU Saathi ready');
  if (!process.env.ADMIN_API_KEY) app.log.info(`admin key stored in ${join(config.dataDir, 'admin.key')}`);

  startScheduler();
  embedInBackground(app.log);
  setInterval(() => { try { purgeOld(); } catch { /* next tick */ } }, 6 * 3600_000).unref();

  const stop = async (sig) => { app.log.info(`${sig}: draining`); await app.close(); closeDb(); process.exit(0); };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('src/server.js')) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
