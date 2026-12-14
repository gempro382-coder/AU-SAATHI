// Administrator API. Every route requires the admin key (Authorization:
// Bearer ...) and every state-changing call is written to the audit log.
import { timingSafeEqual, createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import config, { ROOT } from '../config.js';
import { getDb, getSetting, audit, now } from '../db.js';
import { startCrawl, cancelCrawl, crawlStatus, activateSnapshot, nextScheduledCrawl } from '../crawl/pipeline.js';
import { buildIndex, indexStats, loadVectors } from '../index/store.js';
import { embedMissing, embeddingsEnabled } from '../index/embed.js';
import { getRuntime, saveRuntime, activateRuntime, listRuntimeVersions, DEFAULT_RUNTIME } from '../ops/runtimeConfig.js';
import { dashboard, prometheus, liveStats } from '../ops/metrics.js';
import { llmHealth } from '../answer/llm.js';
import { answerTurn, clearAnswerCache } from '../answer/engine.js';
import { retrieve } from '../index/retrieve.js';
import { publicStats } from './public.js';

const digest = (s) => createHash('sha256').update(String(s)).digest();
function isAdmin(req) {
  const h = req.headers.authorization || '';
  const key = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  return key.length > 0 && timingSafeEqual(digest(key), digest(config.adminKey));
}
const actorOf = (req) => String(req.headers['x-admin-actor'] || 'admin').replace(/[^\w .@-]/g, '').slice(0, 60) || 'admin';

let embedJob = null;
export function embedInBackground(log) {
  if (embedJob || !embeddingsEnabled()) return embedJob;
  embedJob = { startedAt: now(), done: 0, total: 0 };
  embedMissing({ onProgress: (d, n) => { embedJob.done = d; embedJob.total = n; } })
    .then((r) => { if (r.embedded) { loadVectors(); clearAnswerCache(); } log?.info({ embed: r }, 'embedding pass finished'); })
    .catch((e) => log?.warn({ err: String(e.message) }, 'embedding unavailable; lexical retrieval only'))
    .finally(() => { embedJob = null; });
  return embedJob;
}

export default async function adminRoutes(app) {
  app.addHook('onRequest', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'unauthorized', message: 'Admin key required.' });
  });

  // ---- status --------------------------------------------------------------
  app.get('/status', async () => {
    const db = getDb();
    const staleCut = new Date(Date.now() - config.crawl.staleAfterHours * 3600_000).toISOString();
    const outdatedCut = new Date(Date.now() - config.crawl.outdatedAfterDays * 86400_000).toISOString();
    const last = getSetting('last_successful_crawl');
    return {
      env: config.env, version: config.version,
      crawl: { ...crawlStatus(), lastSuccess: last, nextScheduled: nextScheduledCrawl(), intervalHours: config.crawl.intervalHours, autoSchedule: config.crawl.autoSchedule, site: config.crawl.site,
        hoursSinceSuccess: last ? Number(((Date.now() - Date.parse(last.at)) / 3600_000).toFixed(1)) : null },
      index: indexStats(),
      embedding: { enabled: embeddingsEnabled(), model: config.retrieval.embeddingModel, job: embedJob },
      urls: Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM urls GROUP BY status').all().map((r) => [r.status, r.n])),
      health: {
        stale: db.prepare("SELECT COUNT(*) n FROM urls WHERE version_id IS NOT NULL AND status IN ('indexed','unchanged','failed') AND (last_success IS NULL OR last_success < ?)").get(staleCut).n,
        outdated: db.prepare("SELECT COUNT(*) n FROM urls WHERE status IN ('indexed','unchanged') AND lastmod IS NOT NULL AND lastmod < ?").get(outdatedCut).n,
        failing: db.prepare("SELECT COUNT(*) n FROM urls WHERE status = 'failed'").get().n,
        conflictsOpen: db.prepare("SELECT COUNT(*) n FROM conflicts WHERE status='open'").get().n,
      },
      llm: llmHealth(), runtime: { version: getRuntime().version, enabled: getRuntime().enabled }, live: { ...liveStats(), ...publicStats() },
    };
  });

  // ---- content refresh -----------------------------------------------------
  app.post('/refresh', { schema: { body: { type: 'object', additionalProperties: false, properties: { force: { type: 'boolean' }, limit: { type: 'integer', minimum: 1, maximum: 100000 }, note: { type: 'string', maxLength: 200 } } } } }, async (req, reply) => {
    const r = startCrawl({ trigger: 'admin', actor: actorOf(req), force: req.body?.force, limit: req.body?.limit, note: req.body?.note });
    if (!r.started) return reply.code(409).send({ error: 'already_running', runId: r.runId, message: 'A refresh is already in progress.' });
    audit(actorOf(req), 'crawl.start', { runId: r.runId, ...req.body });
    return reply.code(202).send({ runId: r.runId, status: 'running' });
  });
  app.post('/refresh/cancel', async (req) => { const ok = cancelCrawl(); if (ok) audit(actorOf(req), 'crawl.cancel'); return { cancelled: ok }; });

  app.get('/crawl/runs', async () => getDb().prepare('SELECT id, trigger, actor, status, started_at, finished_at, stats, error FROM crawl_runs ORDER BY id DESC LIMIT 30').all().map((r) => ({ ...r, stats: r.stats ? JSON.parse(r.stats) : null })));
  app.get('/crawl/runs/:id/events', async (req) => getDb().prepare('SELECT at, level, url, message FROM crawl_events WHERE run_id = ? AND (? = \'all\' OR level != \'info\') ORDER BY id DESC LIMIT 500').all(Number(req.params.id), req.query.level || 'all'));

  app.get('/urls', async (req) => {
    const db = getDb();
    const status = String(req.query.status || '');
    const q = `%${String(req.query.q || '').slice(0, 100)}%`;
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const staleCut = new Date(Date.now() - config.crawl.staleAfterHours * 3600_000).toISOString();
    const outdatedCut = new Date(Date.now() - config.crawl.outdatedAfterDays * 86400_000).toISOString();
    const cols = 'url, status, http_status, reason, final_url, duplicate_of, lastmod, last_fetched, last_success, last_changed, fail_count';
    if (status === 'stale') return db.prepare(`SELECT ${cols} FROM urls WHERE version_id IS NOT NULL AND status IN ('indexed','unchanged','failed') AND (last_success IS NULL OR last_success < ?) AND url LIKE ? ORDER BY last_success LIMIT ?`).all(staleCut, q, limit);
    if (status === 'outdated') return db.prepare(`SELECT ${cols} FROM urls WHERE status IN ('indexed','unchanged') AND lastmod IS NOT NULL AND lastmod < ? AND url LIKE ? ORDER BY lastmod LIMIT ?`).all(outdatedCut, q, limit);
    if (status) return db.prepare(`SELECT ${cols} FROM urls WHERE status = ? AND url LIKE ? ORDER BY url LIMIT ?`).all(status, q, limit);
    return db.prepare(`SELECT ${cols} FROM urls WHERE url LIKE ? ORDER BY url LIMIT ?`).all(q, limit);
  });

  // ---- conflict register ---------------------------------------------------
  app.get('/conflicts', async (req) => getDb().prepare('SELECT * FROM conflicts WHERE status = ? ORDER BY last_seen DESC, id DESC LIMIT 300').all(String(req.query.status || 'open')).map((c) => ({ ...c, detail: JSON.parse(c.detail || '{}') })));
  app.post('/conflicts/:id', { schema: { body: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['open', 'resolved', 'ignored'] } } } } }, async (req, reply) => {
    const r = getDb().prepare('UPDATE conflicts SET status=?, resolved_by=?, resolved_at=? WHERE id=?').run(req.body.status, actorOf(req), now(), Number(req.params.id));
    if (!r.changes) return reply.code(404).send({ error: 'not_found' });
    audit(actorOf(req), 'conflict.update', { id: Number(req.params.id), status: req.body.status });
    buildIndex(); clearAnswerCache();
    return { ok: true };
  });

  // ---- index snapshots: versioning + rollback --------------------------------
  app.get('/snapshots', async () => ({ active: getSetting('active_snapshot'), snapshots: getDb().prepare('SELECT * FROM snapshots ORDER BY id DESC').all() }));
  app.post('/snapshots/:id/activate', async (req) => activateSnapshot(Number(req.params.id), actorOf(req)));
  app.post('/embed', async (req, reply) => { const j = embedInBackground(req.log); return j ? reply.code(202).send({ status: 'running' }) : reply.code(409).send({ error: 'embeddings_disabled' }); });

  // ---- runtime configuration: versioning + rollback --------------------------
  app.get('/config', async () => ({ ...listRuntimeVersions(), active: getRuntime(), defaults: DEFAULT_RUNTIME }));
  app.put('/config', { schema: { body: { type: 'object', required: ['config'], properties: { config: { type: 'object' }, note: { type: 'string', maxLength: 200 } } } } }, async (req) => { const r = saveRuntime(req.body.config, actorOf(req), req.body.note); clearAnswerCache(); return r; });
  app.post('/config/versions/:id/activate', async (req) => { const r = activateRuntime(Number(req.params.id), actorOf(req)); clearAnswerCache(); return r; });

  // ---- observability ---------------------------------------------------------
  app.get('/dashboard', async (req) => dashboard(Math.min(Number(req.query.hours) || 24, 24 * 30)));
  app.get('/interactions', async (req) => getDb().prepare(`SELECT id, at, lang, route, question, search_query, answer, citations, abstained, blocked, pii_types, evidence, provider, cached, latency_ms, cost_inr, verifier, feedback, feedback_reason
    FROM interactions WHERE (? = '' OR route = ?) AND (? = 0 OR abstained = 1) AND (? = 0 OR feedback = -1) ORDER BY at DESC LIMIT ?`)
    .all(String(req.query.route || ''), String(req.query.route || ''), req.query.abstained ? 1 : 0, req.query.negative ? 1 : 0, Math.min(Number(req.query.limit) || 50, 200))
    .map((r) => ({ ...r, citations: JSON.parse(r.citations || '[]'), verifier: r.verifier ? JSON.parse(r.verifier) : null })));
  app.get('/audit', async () => getDb().prepare('SELECT at, actor, action, detail FROM admin_audit ORDER BY id DESC LIMIT 100').all());
  app.get('/metrics', async (req, reply) => {
    const idx = indexStats(); const s = publicStats();
    reply.type('text/plain; version=0.0.4');
    return prometheus({ index_pages: idx.pages, index_chunks: idx.chunks, in_flight: s.inFlight, sessions: s.sessions, open_conflicts: idx.openConflicts });
  });

  // ---- playground: one question with the full decision trace -----------------
  app.post('/debug/ask', { schema: { body: { type: 'object', required: ['question'], properties: { question: { type: 'string', maxLength: 600 }, lang: { type: 'string' } } } } }, async (req) => {
    const res = await answerTurn({ question: req.body.question, lang: req.body.lang });
    const ret = await retrieve(req.body.question, {});
    return { response: res, retrieval: { lang: ret.analysis.lang, terms: [...ret.analysis.terms], corrections: ret.analysis.corrections, dense: ret.dense, results: ret.results.map((r) => ({ url: r.chunk.url, title: r.chunk.title, section: r.chunk.heading, kind: r.chunk.kind, evidence: Number(r.evidence.toFixed(3)), coverage: Number(r.coverage.toFixed(3)), proximity: Number((r.proximity ?? 0).toFixed(2)), cosine: Number(r.cos.toFixed(3)), bm25: Number(r.bm25.toFixed(2)), text: r.chunk.text.slice(0, 400) })) } };
  });

  // ---- latest benchmark results ----------------------------------------------
  app.get('/eval', async () => {
    const out = {};
    for (const f of ['results.json', 'redteam.json', 'loadtest.json']) {
      const p = join(ROOT, 'eval', 'reports', f);
      if (existsSync(p)) { try { out[f.replace('.json', '')] = JSON.parse(readFileSync(p, 'utf8')); } catch { /* ignore */ } }
    }
    return out;
  });
}
