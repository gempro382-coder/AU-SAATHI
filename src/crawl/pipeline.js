// Crawl pipeline: discover -> fetch -> normalise -> dedupe -> chunk -> snapshot
// -> conflict detection -> activate.
//
// A run never mutates the live index. It builds a new snapshot (a manifest of
// page versions) and only moves the ACTIVE pointer when the snapshot passes a
// sanity gate, so a broken crawl cannot wipe out what customers are served.
import { EventEmitter } from 'node:events';
import https from 'node:https';
import http from 'node:http';
import { deflateSync, inflateSync, createGunzip, createBrotliDecompress, createInflate } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import config from '../config.js';
import { getDb, now, tx, getSetting, setSetting, audit } from '../db.js';
import { parseRobots, robotsFor } from './robots.js';
import { discoverSitemaps } from './sitemap.js';
import { extractPage, sha } from './extract.js';
import { chunkPage, learnBoilerplate } from './chunk.js';
import { simhash, parseSim, hamming } from './simhash.js';
import { detectConflicts } from './conflicts.js';
import { scanContent } from '../safety/injection.js';

export const crawlEvents = new EventEmitter();
let current = null; // the single in-flight run

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const packBlocks = (blocks) => deflateSync(Buffer.from(JSON.stringify(blocks)));
export const unpackBlocks = (buf) => (buf ? JSON.parse(inflateSync(Buffer.from(buf)).toString('utf8')) : []);

// ---------------------------------------------------------------------------
// URL policy
// ---------------------------------------------------------------------------
const TRACKING = /^(utm_[a-z]+|gclid|fbclid|msclkid|mc_cid|mc_eid|_ga|ref|source)$/i;

export function normaliseUrl(raw, base) {
  let u;
  try { u = new URL(raw, base); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
  u.pathname = u.pathname.replace(/\/{2,}/g, '/');
  const href = u.href;
  return u.pathname === '/' && !u.search ? href.replace(/\/$/, '') : href;
}

export function makePolicy(site, robots) {
  const host = new URL(site).hostname.replace(/^www\./, '');
  const exclude = config.crawl.exclude.map((p) => new RegExp(p, 'i'));
  return (url) => {
    let u;
    try { u = new URL(url); } catch { return { ok: false, reason: 'invalid url' }; }
    if (u.hostname.replace(/^www\./, '') !== host) return { ok: false, reason: 'off-site host' };
    const pq = u.pathname + u.search;
    if (/\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|pptx?|mp4|mp3|apk|ics|xml|json|css|js)$/i.test(u.pathname)) return { ok: false, reason: 'non-html resource' };
    const hit = exclude.find((re) => re.test(pq));
    if (hit) return { ok: false, reason: `excluded by policy (${hit.source})` };
    if (!robots.allowed(pq)) return { ok: false, reason: 'disallowed by robots.txt' };
    return { ok: true };
  };
}

// URL-derived category, used as a retrieval feature and for admin filters.
export function categoryOf(url) {
  const p = new URL(url).pathname.split('/').filter(Boolean);
  if (!p.length) return 'home';
  if (p[0] === 'blogs') return 'blog';
  return p.slice(0, 2).join('/');
}

// ---------------------------------------------------------------------------
// HTTP with timeout, bounded size, retry + exponential backoff, manual redirects
// ---------------------------------------------------------------------------
// Plain node:http(s) with a minimal, honestly-labelled header set. The site's
// bot protection challenges clients that send browser-style fetch metadata
// alongside a bot user-agent, so we send exactly what a simple crawler should.
// A challenge response is treated as a STOP signal - never solved or evaded.
const agents = { 'https:': new https.Agent({ keepAlive: true, maxSockets: 16 }), 'http:': new http.Agent({ keepAlive: true, maxSockets: 16 }) };

function httpGet(url, { headers = {}, binary = false, signal } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, {
      agent: agents[u.protocol],
      timeout: config.crawl.timeoutMs,
      headers: { 'user-agent': config.crawl.userAgent, accept: '*/*', 'accept-encoding': 'gzip, br', ...headers },
    }, (res) => {
      const out = { status: res.statusCode, headers: { get: (k) => { const v = res.headers[k.toLowerCase()]; return Array.isArray(v) ? v[0] : v ?? null; } }, body: null };
      if (res.headers['cf-mitigated'] || (res.statusCode === 403 && /cloudflare|akamai/i.test(String(res.headers.server || '')))) {
        res.resume();
        return reject(Object.assign(new Error('blocked by site bot protection (challenge)'), { permanent: true, blocked: true }));
      }
      if ((res.statusCode >= 300 && res.statusCode < 400) || res.statusCode === 304) { res.resume(); return resolve(out); }
      if (Number(res.headers['content-length'] || 0) > config.crawl.maxBytes) {
        req.destroy();
        return reject(Object.assign(new Error('response too large'), { permanent: true }));
      }
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      const stream = enc === 'gzip' ? res.pipe(createGunzip()) : enc === 'br' ? res.pipe(createBrotliDecompress()) : enc === 'deflate' ? res.pipe(createInflate()) : res;
      const parts = []; let size = 0;
      stream.on('data', (d) => {
        size += d.length;
        if (size > config.crawl.maxBytes) { req.destroy(); reject(Object.assign(new Error('response too large'), { permanent: true })); } else parts.push(d);
      });
      stream.on('end', () => { const buf = Buffer.concat(parts); out.body = binary ? buf : buf.toString('utf8'); resolve(out); });
      stream.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (signal) {
      if (signal.aborted) req.destroy(new Error('cancelled'));
      else signal.addEventListener('abort', () => req.destroy(new Error('cancelled')), { once: true });
    }
  });
}

async function withRetry(fn, { retries = config.crawl.retries, signal } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw new Error('cancelled');
    try {
      const r = await fn();
      // 429 / 5xx are transient; everything else is a final answer
      if (r.status === 429 || r.status >= 500) {
        lastErr = Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
        const ra = Number(r.headers.get('retry-after'));
        await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 30) * 1000 : 500 * 2 ** attempt + Math.random() * 300);
        continue;
      }
      return r;
    } catch (e) {
      if (e.permanent || signal?.aborted) throw e;
      lastErr = e;
      await sleep(500 * 2 ** attempt + Math.random() * 300);
    }
  }
  throw lastErr;
}

// Follow redirects by hand so every hop is checked against the URL policy.
async function fetchPage(url, cond, policy, signal, get = httpGet) {
  const chain = [];
  let cur = url;
  for (let hop = 0; hop < 6; hop++) {
    const headers = hop === 0 ? cond : {};
    const res = await withRetry(() => get(cur, { headers, signal }), { signal });
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      const loc = res.headers.get('location');
      const next = loc && normaliseUrl(loc, cur);
      if (!next) return { kind: 'failed', status: res.status, reason: 'redirect without location', chain };
      chain.push(next);
      const p = policy(next);
      if (!p.ok) return { kind: 'excluded', status: res.status, reason: `redirects to ${next}: ${p.reason}`, chain, finalUrl: next };
      if (chain.filter((c) => c === next).length > 1) return { kind: 'failed', status: res.status, reason: 'redirect loop', chain };
      cur = next;
      continue;
    }
    return { kind: 'response', res, finalUrl: cur, chain };
  }
  return { kind: 'failed', status: 310, reason: 'too many redirects', chain };
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------
export function crawlStatus() {
  return current ? { running: true, runId: current.runId, stage: current.stage, stats: current.stats, startedAt: current.startedAt } : { running: false };
}
export function cancelCrawl() {
  if (!current) return false;
  current.abort.abort();
  return true;
}

/**
 * Start a crawl run. Only one run at a time (returns the running one otherwise).
 * @param {{trigger?:string, actor?:string, limit?:number, force?:boolean}} opts
 */
export function startCrawl(opts = {}) {
  if (current) return { started: false, runId: current.runId, promise: current.promise };
  const db = getDb();
  const startedAt = now();
  const runId = Number(db.prepare('INSERT INTO crawl_runs(trigger, actor, status, started_at) VALUES(?,?,?,?)')
    .run(opts.trigger || 'admin', opts.actor || null, 'running', startedAt).lastInsertRowid);
  const state = {
    runId, startedAt, stage: 'starting', abort: new AbortController(),
    stats: { discovered: 0, queued: 0, fetched: 0, indexed: 0, changed: 0, unchanged: 0, notModified: 0, redirected: 0, duplicate: 0, nearDuplicate: 0, excluded: 0, failed: 0, removed: 0, thin: 0, quarantined: 0, bytes: 0 },
  };
  current = state;
  const insEvent = db.prepare('INSERT INTO crawl_events(run_id, at, level, url, message) VALUES(?,?,?,?,?)');
  const log = (level, url, message) => {
    insEvent.run(runId, now(), level, url || null, String(message).slice(0, 500));
    if (level !== 'info') crawlEvents.emit('log', { runId, level, url, message });
  };

  state.promise = runCrawl(state, opts, log)
    .then((result) => {
      db.prepare('UPDATE crawl_runs SET status=?, finished_at=?, stats=? WHERE id=?').run(result.status, now(), JSON.stringify(state.stats), runId);
      if (result.status === 'success' || result.status === 'partial') setSetting('last_successful_crawl', { at: now(), runId, snapshotId: result.snapshotId });
      audit(opts.actor || 'system', 'crawl.finished', { runId, status: result.status, snapshotId: result.snapshotId });
      crawlEvents.emit('finished', { runId, ...result });
      return { runId, ...result, stats: state.stats };
    })
    .catch((e) => {
      const cancelled = state.abort.signal.aborted;
      db.prepare('UPDATE crawl_runs SET status=?, finished_at=?, stats=?, error=? WHERE id=?')
        .run(cancelled ? 'cancelled' : 'failed', now(), JSON.stringify(state.stats), String(e.stack || e.message).slice(0, 2000), runId);
      log('error', null, `run ${cancelled ? 'cancelled' : 'failed'}: ${e.message}`);
      crawlEvents.emit('finished', { runId, status: cancelled ? 'cancelled' : 'failed', error: e.message });
      return { runId, status: cancelled ? 'cancelled' : 'failed', error: e.message, stats: state.stats };
    })
    .finally(() => { current = null; });
  return { started: true, runId, promise: state.promise };
}

async function runCrawl(state, opts, log) {
  const db = getDb();
  const { stats } = state;
  const signal = state.abort.signal;
  const site = config.crawl.site;

  // The transport is injectable: the default talks to the live site; tests and
  // offline environments supply a directory of saved pages instead.
  const get = opts.transport || httpGet;

  // 1. robots.txt -----------------------------------------------------------
  state.stage = 'robots';
  let robotsTxt = '';
  try {
    const r = await withRetry(() => get(new URL('/robots.txt', site).href, { signal }), { signal });
    if (r.status === 200) robotsTxt = r.body;
  } catch (e) { log('warn', null, `robots.txt unavailable (${e.message}); continuing with policy exclusions only`); }
  const robotsParsed = parseRobots(robotsTxt);
  const robots = robotsFor(robotsParsed, config.crawl.robotsAgent);
  const policy = makePolicy(site, robots);
  const delayMs = opts.transport ? 0 : Math.max(config.crawl.delayMs, (robots.delay || 0) * 1000);

  // 2. sitemap discovery ----------------------------------------------------
  state.stage = 'sitemap';
  const starts = robotsParsed.sitemaps.length ? robotsParsed.sitemaps : [new URL('/sitemap.xml', site).href];
  const { urls: found, files } = await discoverSitemaps(starts, async (u) => {
    const r = await withRetry(() => get(u, { binary: true, signal }), { signal });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    return r.body;
  }, log);
  log('info', null, `sitemaps: ${files.map((f) => `${f.url} (${f.count})`).join(', ')}`);
  if (!found.length) throw new Error('no URLs discovered from sitemap (see crawl log); previous index left active');

  const frontier = new Map();
  for (const f of found) {
    const url = normaliseUrl(f.url);
    if (url && !frontier.has(url)) frontier.set(url, { url, lastmod: f.lastmod, sitemap: f.sitemap });
  }
  stats.discovered = frontier.size;

  const upsertUrl = db.prepare(`INSERT INTO urls(url, sitemap, lastmod, first_seen) VALUES(?,?,?,?)
    ON CONFLICT(url) DO UPDATE SET sitemap=excluded.sitemap, lastmod=COALESCE(excluded.lastmod, urls.lastmod)`);
  const setState = db.prepare('UPDATE urls SET status=?, http_status=?, reason=?, last_fetched=? WHERE url=?');
  tx(() => { for (const f of frontier.values()) upsertUrl.run(f.url, f.sitemap, f.lastmod, now()); });

  // URLs that left the sitemap are retired from the next snapshot.
  const known = db.prepare("SELECT url FROM urls WHERE status NOT IN ('removed') AND sitemap IS NOT NULL").all();
  tx(() => {
    for (const k of known) if (!frontier.has(k.url)) {
      db.prepare("UPDATE urls SET status='removed', reason='no longer in sitemap' WHERE url=?").run(k.url);
      stats.removed++;
    }
  });

  // 3. policy filter --------------------------------------------------------
  let queue = [];
  tx(() => {
    for (const f of frontier.values()) {
      const p = policy(f.url);
      if (!p.ok) { setState.run('excluded', null, p.reason, now(), f.url); stats.excluded++; } else queue.push(f.url);
    }
  });
  const cap = opts.limit || config.crawl.maxPages;
  if (cap) queue = queue.slice(0, cap);
  stats.queued = queue.length;

  // 4. fetch ----------------------------------------------------------------
  state.stage = 'fetch';
  const getUrl = db.prepare('SELECT * FROM urls WHERE url=?');
  const insVersion = db.prepare(`INSERT INTO page_versions(url, content_hash, title, description, lang, category, lastmod, fetched_at, text_len, blocks)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(url, content_hash) DO UPDATE SET fetched_at=excluded.fetched_at RETURNING id`);
  const processed = new Set();
  let blockedStreak = 0;
  const extra = []; // canonical / redirect targets discovered during the run

  const handle = async (url, origin = null) => {
    if (processed.has(url)) return;
    processed.add(url);
    const row = getUrl.get(url);
    const cond = {};
    if (!opts.force && row?.version_id) {
      if (row.etag) cond['if-none-match'] = row.etag;
      if (row.last_modified) cond['if-modified-since'] = row.last_modified;
    }
    let out;
    try { out = await fetchPage(url, cond, policy, signal, get); blockedStreak = 0; } catch (e) {
      if (signal.aborted) throw e;
      if (e.blocked && ++blockedStreak >= 8) {
        // The site is refusing the crawler. Stop instead of hammering or evading.
        log('error', url, 'site bot protection is challenging the crawler; run stopped. Ask the site owner to allow-list the crawler.');
        state.abort.abort();
        throw new Error('stopped: blocked by site bot protection');
      }
      stats.failed++;
      db.prepare('UPDATE urls SET status=?, reason=?, last_fetched=?, fail_count=fail_count+1 WHERE url=?')
        .run('failed', e.message, now(), url);
      log('error', url, `fetch failed after retries: ${e.message}`);
      return;
    }
    stats.fetched++;
    if (out.kind === 'excluded') { setState.run('excluded', out.status, out.reason, now(), url); stats.excluded++; return; }
    if (out.kind === 'failed') {
      stats.failed++;
      db.prepare('UPDATE urls SET status=?, http_status=?, reason=?, last_fetched=?, fail_count=fail_count+1 WHERE url=?').run('failed', out.status, out.reason, now(), url);
      log('error', url, out.reason);
      return;
    }
    const { res, finalUrl } = out;
    if (finalUrl !== url) {
      // 301/302 chain collapses to its final URL: the source is an alias only.
      db.prepare("UPDATE urls SET status='redirected', http_status=?, reason=?, final_url=?, last_fetched=?, version_id=NULL WHERE url=?")
        .run(301, `redirects to ${finalUrl}`, finalUrl, now(), url);
      stats.redirected++;
      if (!frontier.has(finalUrl) && !processed.has(finalUrl)) {
        upsertUrl.run(finalUrl, null, row?.lastmod || null, now());
        // reuse the response we already have for the redirect target
        processed.add(finalUrl);
        return ingest(finalUrl, res, getUrl.get(finalUrl));
      }
      return;
    }
    return ingest(url, res, row);
  };

  const ingest = (url, res, row) => {
    const t = now();
    if (res.status === 304) {
      stats.notModified++; stats.unchanged++;
      db.prepare("UPDATE urls SET status='unchanged', http_status=304, reason=NULL, last_fetched=?, last_success=?, fail_count=0 WHERE url=?").run(t, t, url);
      return;
    }
    if (res.status === 404 || res.status === 410) {
      db.prepare("UPDATE urls SET status='removed', http_status=?, reason='page gone', last_fetched=?, version_id=NULL WHERE url=?").run(res.status, t, url);
      stats.removed++;
      return;
    }
    if (res.status !== 200) {
      stats.failed++;
      db.prepare('UPDATE urls SET status=?, http_status=?, reason=?, last_fetched=?, fail_count=fail_count+1 WHERE url=?').run('failed', res.status, `HTTP ${res.status}`, t, url);
      log('error', url, `HTTP ${res.status}`);
      return;
    }
    const ctype = res.headers.get('content-type') || '';
    if (!/html/i.test(ctype)) { setState.run('excluded', 200, `not html (${ctype.split(';')[0]})`, t, url); stats.excluded++; return; }
    stats.bytes += res.body.length;

    let page;
    try { page = extractPage(res.body, url); } catch (e) {
      stats.failed++;
      db.prepare('UPDATE urls SET status=?, http_status=?, reason=?, last_fetched=?, fail_count=fail_count+1 WHERE url=?').run('failed', 200, `parse error: ${e.message}`, t, url);
      log('error', url, `parse error: ${e.message}`);
      return;
    }
    if (/noindex/.test(page.robots)) { setState.run('excluded', 200, 'meta robots noindex', t, url); stats.excluded++; return; }

    // rel=canonical pointing elsewhere: this URL is a duplicate of the canonical
    const canonical = page.canonical && normaliseUrl(page.canonical);
    if (canonical && canonical !== url && policy(canonical).ok) {
      db.prepare("UPDATE urls SET status='duplicate', http_status=200, reason='canonical points elsewhere', canonical=?, duplicate_of=?, last_fetched=?, version_id=NULL WHERE url=?")
        .run(canonical, canonical, t, url);
      stats.duplicate++;
      if (!frontier.has(canonical) && !processed.has(canonical)) { upsertUrl.run(canonical, null, null, t); extra.push(canonical); }
      return;
    }

    const sim = simhash(page.text);
    const changed = !row || row.content_hash !== page.contentHash;
    const versionId = Number(insVersion.get(url, page.contentHash, page.title, page.description, page.lang, categoryOf(url),
      row?.lastmod || null, t, page.text.length, packBlocks(page.blocks)).id);
    db.prepare(`UPDATE urls SET status=?, http_status=200, reason=NULL, final_url=NULL, canonical=?, etag=?, last_modified=?, content_hash=?, simhash=?,
      duplicate_of=NULL, version_id=?, last_fetched=?, last_success=?, last_changed=CASE WHEN ? THEN ? ELSE last_changed END, fail_count=0 WHERE url=?`)
      .run(changed ? 'indexed' : 'unchanged', canonical, res.headers.get('etag'), res.headers.get('last-modified'), page.contentHash, sim,
        versionId, t, t, changed ? 1 : 0, t, url);
    if (changed) { stats.changed++; if (row?.content_hash) log('info', url, 'content changed since last crawl'); } else stats.unchanged++;
  };

  const worker = async () => {
    for (;;) {
      if (signal.aborted) throw new Error('cancelled');
      const url = queue.shift() ?? extra.shift();
      if (!url) return;
      await handle(url);
      await sleep(delayMs);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, config.crawl.concurrency) }, worker));
  if (extra.length) await worker();

  // 5. duplicates -----------------------------------------------------------
  state.stage = 'dedupe';
  const live = db.prepare("SELECT url, content_hash, simhash, lastmod, version_id FROM urls WHERE status IN ('indexed','unchanged') AND version_id IS NOT NULL").all();
  // exact duplicates: same content hash -> keep the shortest URL
  const byHash = new Map();
  for (const r of live) (byHash.get(r.content_hash) || byHash.set(r.content_hash, []).get(r.content_hash)).push(r);
  const dropped = new Set();
  tx(() => {
    for (const group of byHash.values()) {
      if (group.length < 2) continue;
      group.sort((a, b) => a.url.length - b.url.length || a.url.localeCompare(b.url));
      for (const dup of group.slice(1)) {
        db.prepare("UPDATE urls SET status='duplicate', reason='identical content', duplicate_of=?, version_id=NULL WHERE url=?").run(group[0].url, dup.url);
        dropped.add(dup.url); stats.duplicate++;
      }
    }
  });
  // near duplicates: SimHash distance <= 3 -> one page wins, the other is an alias
  const rest = live.filter((r) => !dropped.has(r.url) && r.simhash).map((r) => ({ ...r, sim: parseSim(r.simhash) }));
  const nearPairs = [];
  for (let i = 0; i < rest.length; i++) {
    if (dropped.has(rest[i].url)) continue;
    for (let j = i + 1; j < rest.length; j++) {
      if (dropped.has(rest[j].url)) continue;
      if (hamming(rest[i].sim, rest[j].sim) <= 3) {
        const [keep, alias] = (rest[i].lastmod || '') >= (rest[j].lastmod || '') ? [rest[i], rest[j]] : [rest[j], rest[i]];
        nearPairs.push({ keep: keep.url, alias: alias.url, keepVersion: keep.version_id, aliasVersion: alias.version_id });
        dropped.add(alias.url);
        if (alias === rest[i]) break;
      }
    }
  }
  tx(() => {
    for (const p of nearPairs) {
      db.prepare("UPDATE urls SET status='duplicate', reason='near-duplicate (SimHash)', duplicate_of=? WHERE url=?").run(p.keep, p.alias);
      stats.nearDuplicate++;
    }
  });

  // 6. chunk new versions ---------------------------------------------------
  state.stage = 'index';
  const indexable = db.prepare("SELECT u.url, u.version_id FROM urls u WHERE u.status IN ('indexed','unchanged','failed') AND u.version_id IS NOT NULL").all();
  const needChunks = db.prepare('SELECT v.id, v.url, v.blocks FROM page_versions v WHERE v.id IN (SELECT version_id FROM urls WHERE version_id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM chunks c WHERE c.version_id = v.id) AND v.blocks IS NOT NULL').all();
  if (needChunks.length) {
    // Boilerplate is learned from the whole current corpus, then frozen with the run.
    let boiler = new Set(getSetting('boilerplate', []));
    if (needChunks.length > 40 || !boiler.size) {
      const all = db.prepare('SELECT blocks FROM page_versions WHERE id IN (SELECT version_id FROM urls WHERE version_id IS NOT NULL) AND blocks IS NOT NULL').all();
      boiler = learnBoilerplate(all.map((r) => unpackBlocks(r.blocks)));
      setSetting('boilerplate', [...boiler]);
      log('info', null, `boilerplate blocks learned: ${boiler.size}`);
    }
    const insChunk = db.prepare('INSERT INTO chunks(version_id, ord, kind, heading, anchor, text, text_hash) VALUES(?,?,?,?,?,?,?)');
    for (let i = 0; i < needChunks.length; i += 100) {
      tx(() => {
        for (const v of needChunks.slice(i, i + 100)) {
          const chunks = chunkPage(unpackBlocks(v.blocks), boiler);
          let ord = 0;
          for (const c of chunks) {
            if (scanContent(c.text)) { stats.quarantined++; log('warn', v.url, `chunk quarantined: instruction-like content ("${c.text.slice(0, 80)}")`); continue; }
            insChunk.run(v.id, ord++, c.kind, c.heading || null, null, c.text, c.text_hash);
          }
          if (!ord) {
            db.prepare("UPDATE urls SET status='thin', reason='no indexable content after cleaning' WHERE url=? AND version_id=?").run(v.url, v.id);
            stats.thin++;
          }
        }
      });
      await sleep(0);
    }
  }

  // 7. snapshot -------------------------------------------------------------
  state.stage = 'snapshot';
  const manifest = db.prepare("SELECT url, version_id FROM urls WHERE status IN ('indexed','unchanged','failed') AND version_id IS NOT NULL ORDER BY url").all()
    .filter((r) => !dropped.has(r.url));
  const chunkCount = db.prepare(`SELECT COUNT(*) n FROM chunks WHERE version_id IN (${manifest.map(() => '?').join(',') || 'NULL'})`).get(...manifest.map((m) => m.version_id)).n;
  const corpusHash = sha(manifest.map((m) => `${m.url}#${m.version_id}`).join('\n')).slice(0, 16);
  const prevId = getSetting('active_snapshot');
  const prev = prevId ? db.prepare('SELECT * FROM snapshots WHERE id=?').get(prevId) : null;

  let snapshotId = prevId; let status = stats.failed ? 'partial' : 'success';
  if (prev && prev.corpus_hash === corpusHash) {
    log('info', null, 'no content changes; active snapshot kept');
  } else {
    snapshotId = tx(() => {
      const id = Number(db.prepare('INSERT INTO snapshots(created_at, run_id, pages, chunks, corpus_hash, note) VALUES(?,?,?,?,?,?)')
        .run(now(), state.runId, manifest.length, chunkCount, corpusHash, opts.note || null).lastInsertRowid);
      const ins = db.prepare('INSERT INTO snapshot_pages(snapshot_id, url, version_id) VALUES(?,?,?)');
      for (const m of manifest) ins.run(id, m.url, m.version_id);
      return id;
    });
    // Sanity gate: a partial run must not replace a healthy index.
    const partialRun = Boolean(cap);
    const shrunk = prev && manifest.length < prev.pages * 0.6;
    if (shrunk && !partialRun && !opts.force) {
      status = 'partial';
      log('error', null, `snapshot ${snapshotId} has ${manifest.length} pages vs ${prev.pages} active; NOT activated (needs admin review)`);
      snapshotId = prevId;
    } else {
      setSetting('active_snapshot', snapshotId);
      log('info', null, `snapshot ${snapshotId} activated: ${manifest.length} pages, ${chunkCount} chunks, corpus ${corpusHash}`);
      crawlEvents.emit('activated', { snapshotId });
    }
  }
  stats.indexed = manifest.length;

  // 8. conflict register ----------------------------------------------------
  state.stage = 'conflicts';
  try {
    const c = detectConflicts({ nearPairs });
    log('info', null, `conflict scan: ${c.open} open (${c.created} new, ${c.autoResolved} auto-resolved)`);
    stats.conflictsOpen = c.open;
  } catch (e) { log('warn', null, `conflict scan failed: ${e.message}`); }

  // 9. retention ------------------------------------------------------------
  pruneSnapshots();
  return { status, snapshotId };
}

// Keep the last N snapshots for rollback; drop page versions nothing refers to.
export function pruneSnapshots() {
  const db = getDb();
  const active = getSetting('active_snapshot');
  const keep = db.prepare('SELECT id FROM snapshots ORDER BY id DESC LIMIT ?').all(config.crawl.snapshotsToKeep).map((r) => r.id);
  if (active && !keep.includes(active)) keep.push(active);
  if (!keep.length) return;
  tx(() => {
    db.prepare(`DELETE FROM snapshots WHERE id NOT IN (${keep.map(() => '?').join(',')})`).run(...keep);
    db.prepare(`DELETE FROM page_versions WHERE id NOT IN (SELECT version_id FROM snapshot_pages)
      AND id NOT IN (SELECT version_id FROM urls WHERE version_id IS NOT NULL)`).run();
    db.prepare('DELETE FROM embeddings WHERE text_hash NOT IN (SELECT text_hash FROM chunks)').run();
    db.prepare("DELETE FROM crawl_events WHERE run_id NOT IN (SELECT id FROM crawl_runs ORDER BY id DESC LIMIT 30)").run();
  });
}

/** Roll the live index back (or forward) to any retained snapshot. */
export function activateSnapshot(id, actor) {
  const db = getDb();
  const snap = db.prepare('SELECT * FROM snapshots WHERE id=?').get(id);
  if (!snap) throw Object.assign(new Error('snapshot not found'), { statusCode: 404 });
  const previous = getSetting('active_snapshot');
  setSetting('active_snapshot', snap.id);
  audit(actor, 'snapshot.activate', { from: previous, to: snap.id });
  crawlEvents.emit('activated', { snapshotId: snap.id });
  return { previous, active: snap.id };
}

// ---------------------------------------------------------------------------
// Scheduler: guarantees a full refresh at least every `intervalHours`.
// ---------------------------------------------------------------------------
let timer = null;
export function startScheduler() {
  if (timer || !config.crawl.autoSchedule) return;
  const tick = () => {
    if (current) return;
    const last = getSetting('last_successful_crawl');
    const due = !last || Date.now() - Date.parse(last.at) >= config.crawl.intervalHours * 3600_000;
    if (due) startCrawl({ trigger: 'schedule', actor: 'scheduler' });
  };
  timer = setInterval(tick, 5 * 60_000);
  timer.unref();
  setTimeout(tick, 15_000).unref();
}
export function nextScheduledCrawl() {
  const last = getSetting('last_successful_crawl');
  if (!config.crawl.autoSchedule) return null;
  return last ? new Date(Date.parse(last.at) + config.crawl.intervalHours * 3600_000).toISOString() : new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Offline transport: serves a directory of saved pages described by
// manifest.json  [{ "url": "...", "file": "page.html", "lastmod": "...",
//                   "status": 200, "location": "..." }]
// Used by the test-suite and for loading approved content without network.
// ---------------------------------------------------------------------------
export function directoryTransport(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const site = config.crawl.site;
  const byUrl = new Map(manifest.map((m) => [normaliseUrl(m.url, site), m]));
  const headers = (h) => ({ get: (k) => h[k.toLowerCase()] ?? null });
  return async (url, { binary = false } = {}) => {
    const path = new URL(url).pathname;
    if (path === '/robots.txt') return { status: 200, headers: headers({ 'content-type': 'text/plain' }), body: `User-agent: *\nAllow: /\nSitemap: ${new URL('/sitemap.xml', site).href}\n` };
    if (path === '/sitemap.xml') {
      const xml = '<urlset>' + manifest.filter((m) => !m.hidden).map((m) => `<url><loc>${new URL(m.url, site).href.replace(/&/g, '&amp;')}</loc>${m.lastmod ? `<lastmod>${m.lastmod}</lastmod>` : ''}</url>`).join('') + '</urlset>';
      return { status: 200, headers: headers({ 'content-type': 'application/xml' }), body: binary ? Buffer.from(xml) : xml };
    }
    const m = byUrl.get(normaliseUrl(url));
    if (!m) return { status: 404, headers: headers({}), body: '' };
    if (m.location) return { status: m.status || 301, headers: headers({ location: m.location }), body: null };
    const body = m.html ?? readFileSync(join(dir, m.file), 'utf8');
    return { status: m.status || 200, headers: headers({ 'content-type': 'text/html; charset=utf-8' }), body };
  };
}
