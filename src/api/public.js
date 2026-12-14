// Public API, versioned under /v1. These are the only endpoints the widget
// (and therefore any browser) can reach.
import config from '../config.js';
import { answerTurn, recordFeedback, sessionCount } from '../answer/engine.js';
import { retrieve } from '../index/retrieve.js';
import { getIndex, indexStats } from '../index/store.js';
import { publicRuntime, getRuntime } from '../ops/runtimeConfig.js';
import { llmHealth } from '../answer/llm.js';
import { metrics } from '../ops/metrics.js';
import { getSetting } from '../db.js';
import { redact } from '../safety/pii.js';
import { scanInput } from '../safety/injection.js';
import { t } from '../answer/i18n.js';

// --- token-bucket rate limiter, keyed by client address ----------------------
const buckets = new Map();
export function rateLimit(key, cost = 1) {
  const cap = config.limits.burst; const perMs = config.limits.perMinute / 60_000;
  const nowMs = Date.now();
  let b = buckets.get(key);
  if (!b) { b = { tokens: cap, at: nowMs }; buckets.set(key, b); }
  b.tokens = Math.min(cap, b.tokens + (nowMs - b.at) * perMs); b.at = nowMs;
  if (b.tokens < cost) return { ok: false, retryAfter: Math.ceil((cost - b.tokens) / perMs / 1000) };
  b.tokens -= cost;
  return { ok: true };
}
setInterval(() => { const cut = Date.now() - 10 * 60_000; for (const [k, b] of buckets) if (b.at < cut) buckets.delete(k); }, 60_000).unref();

let inFlight = 0;
export const inFlightCount = () => inFlight;

const chatBody = {
  type: 'object', required: ['question'], additionalProperties: false,
  properties: {
    question: { type: 'string', minLength: 1, maxLength: 4000 },
    sessionId: { type: 'string', maxLength: 64 },
    lang: { type: 'string', enum: ['auto', 'en', 'hi', 'hinglish'] },
    stream: { type: 'boolean' },
  },
};

export default async function publicRoutes(app) {
  app.get('/v1/health', async () => {
    const idx = indexStats();
    return { status: idx.chunks > 0 ? 'ok' : 'degraded', reason: idx.chunks > 0 ? undefined : 'index is empty: run a content refresh', time: new Date().toISOString() };
  });

  app.get('/v1/version', async () => {
    const idx = indexStats(); const llm = llmHealth();
    return { service: 'au-saathi', version: config.version, api: config.apiVersion, env: config.env, index: { snapshotId: idx.snapshotId, corpusHash: idx.corpusHash, pages: idx.pages, chunks: idx.chunks, dense: idx.dense }, model: { provider: llm.provider, id: llm.model }, configVersion: getRuntime().version, lastRefresh: getSetting('last_successful_crawl')?.at || null };
  });

  app.get('/v1/widget/config', async (req, reply) => {
    reply.header('cache-control', 'public, max-age=60');
    return publicRuntime();
  });

  async function chat(req, reply, sessionIdFromPath) {
    const rt = getRuntime();
    const ip = req.ip;
    if (!rt.enabled) return reply.code(503).send({ error: 'assistant_disabled', message: 'The assistant is switched off.', fallbackUrl: rt.fallbackUrl });
    const rl = rateLimit(ip);
    if (!rl.ok) { metrics.rateLimited(); return reply.code(429).header('retry-after', rl.retryAfter).send({ error: 'rate_limited', message: 'Too many requests. Please wait a moment.', retryAfter: rl.retryAfter }); }
    // load shedding: fail fast with a useful message instead of queueing forever
    if (inFlight >= config.limits.maxInFlight) { metrics.shed(); return reply.code(503).header('retry-after', 2).send({ error: 'busy', message: t('unavailable', 'en'), retryAfter: 2 }); }

    const { question, lang } = req.body;
    const sessionId = sessionIdFromPath || req.body.sessionId;
    const wantsStream = req.body.stream === true || /text\/event-stream/.test(req.headers.accept || '');
    const abort = new AbortController();
    req.raw.on('close', () => { if (!reply.raw.writableEnded) abort.abort(); });
    inFlight++;
    try {
      if (!wantsStream) {
        const res = await answerTurn({ question, sessionId, lang, clientIp: ip, signal: abort.signal });
        return reply.send(res);
      }
      // Server-sent events: meta -> delta* -> final
      reply.hijack();
      const origin = req.headers.origin;
      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no',
        ...(origin && app.corsAllowed(origin) ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}),
      });
      const send = (event, data) => { if (!reply.raw.writableEnded) reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
      const ping = setInterval(() => { if (!reply.raw.writableEnded) reply.raw.write(': ping\n\n'); }, 15000);
      try {
        const res = await answerTurn({ question, sessionId, lang, clientIp: ip, signal: abort.signal }, { onMeta: (m) => send('meta', m), onDelta: (d) => send('delta', { text: d }) });
        send('final', res);
      } catch (e) {
        req.log.error({ err: e }, 'chat stream failed');
        send('error', { error: 'internal', message: t('unavailable', 'en') });
      } finally { clearInterval(ping); reply.raw.end(); }
    } finally { inFlight--; }
  }

  app.post('/v1/chat', { schema: { body: chatBody } }, (req, reply) => chat(req, reply));
  app.post('/v1/chat/:sessionId/turn', { schema: { body: chatBody, params: { type: 'object', properties: { sessionId: { type: 'string', pattern: '^[\\w-]{8,64}$' } } } } }, (req, reply) => chat(req, reply, req.params.sessionId));

  // Conversational search bar: ranked source passages, no generation.
  app.get('/v1/search', { schema: { querystring: { type: 'object', required: ['q'], properties: { q: { type: 'string', minLength: 2, maxLength: 200 }, limit: { type: 'integer', minimum: 1, maximum: 10 } } } } }, async (req, reply) => {
    const rl = rateLimit(req.ip, 0.5);
    if (!rl.ok) { metrics.rateLimited(); return reply.code(429).header('retry-after', rl.retryAfter).send({ error: 'rate_limited', retryAfter: rl.retryAfter }); }
    const q = redact(req.query.q).text;
    if (scanInput(q).blocked) return { query: q, results: [] };
    const r = await retrieve(q, { topK: req.query.limit || 6 });
    const min = getRuntime().answer.minEvidence * 0.8;
    const seen = new Set();
    return {
      query: q, lang: r.analysis.lang, corrections: r.analysis.corrections,
      results: r.results.filter((x) => x.evidence >= min && !seen.has(x.chunk.url) && seen.add(x.chunk.url)).map((x) => ({ title: x.chunk.title, url: x.chunk.url, section: x.chunk.heading, snippet: x.chunk.text.replace(/\s+/g, ' ').slice(0, 220), score: Number(x.evidence.toFixed(2)), updated: x.chunk.lastmod ? x.chunk.lastmod.slice(0, 10) : null })),
    };
  });

  // Resolve a cited page: what the index holds for it and when it was last verified.
  app.get('/v1/sources', { schema: { querystring: { type: 'object', required: ['url'], properties: { url: { type: 'string', maxLength: 500 } } } } }, async (req, reply) => {
    const idx = getIndex();
    const chunks = idx.chunks.filter((c) => c.url === req.query.url);
    if (!chunks.length) return reply.code(404).send({ error: 'not_found', message: 'This page is not in the current index.' });
    reply.header('cache-control', 'public, max-age=3600');
    return { url: chunks[0].url, title: chunks[0].title, updated: chunks[0].lastmod, lastChecked: chunks[0].fetchedAt, stale: chunks.some((c) => c.stale), sections: [...new Set(chunks.map((c) => c.heading).filter(Boolean))].slice(0, 40), openConflicts: (idx.conflicts.get(chunks[0].url) || []).length };
  });

  app.post('/v1/feedback', { schema: { body: { type: 'object', required: ['id', 'rating'], additionalProperties: false, properties: { id: { type: 'string', pattern: '^tr_[a-f0-9]{20}$' }, rating: { type: 'integer', enum: [1, -1] }, reason: { type: 'string', maxLength: 300 } } } } }, async (req, reply) => {
    const rl = rateLimit(req.ip, 0.25);
    if (!rl.ok) return reply.code(429).send({ error: 'rate_limited' });
    const ok = recordFeedback(req.body.id, req.body.rating, req.body.reason);
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });
}

export const publicStats = () => ({ inFlight, sessions: sessionCount(), rateBuckets: buckets.size });
