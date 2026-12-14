// In-memory retrieval index, built from the ACTIVE snapshot.
//
// The process keeps exactly one immutable index object. A crawl (or a
// rollback) builds a new one and swaps the reference, so requests in flight
// keep reading the old index and the switch is zero-downtime.
import { getDb, getSetting } from '../db.js';
import { terms } from '../nlu/text.js';
import { openConflictsByUrl } from '../crawl/conflicts.js';
import config from '../config.js';

let active = emptyIndex();

function emptyIndex() {
  return { snapshotId: null, chunks: [], postings: new Map(), df: new Map(), avgLen: 1, vocab: new Map(), vectors: null, dim: 0, conflicts: new Map(), pages: 0, builtAt: null, corpusHash: null };
}

export const getIndex = () => active;

// Field weights for BM25F-style scoring: a match in the heading or page title
// says more about what a chunk is about than a match in its body.
const W = { text: 1, heading: 2.2, title: 1.6 };

export const HAS_EMAIL = /[a-z0-9._-]+@[a-z0-9-]+\.[a-z]/i;
export const HAS_PHONE = /\b1[89]00[ -]?\d{3,4}[ -]?\d{3,5}\b|\+91[ -]?\d{2,4}[ -]?\d{6,8}/;

export function buildIndex(snapshotId = getSetting('active_snapshot')) {
  const db = getDb();
  if (!snapshotId) { active = emptyIndex(); return active; }
  const snap = db.prepare('SELECT * FROM snapshots WHERE id=?').get(snapshotId);
  const rows = db.prepare(`
    SELECT c.id, c.kind, c.heading, c.text, c.text_hash, c.ord, sp.url, v.title, v.category, v.lang, v.fetched_at, u.lastmod, u.last_success, u.status
    FROM snapshot_pages sp
    JOIN page_versions v ON v.id = sp.version_id
    JOIN chunks c ON c.version_id = v.id
    LEFT JOIN urls u ON u.url = sp.url
    WHERE sp.snapshot_id = ? ORDER BY sp.url, c.ord`).all(snapshotId);

  const idx = emptyIndex();
  idx.snapshotId = snapshotId;
  idx.corpusHash = snap?.corpus_hash || null;
  idx.pages = snap?.pages || 0;
  let total = 0;
  const staleMs = config.crawl.staleAfterHours * 3600_000;
  rows.forEach((r, i) => {
    const title = cleanTitle(r.title);
    const tf = new Map();
    const add = (text, w) => { for (const t of terms(text)) tf.set(t, (tf.get(t) || 0) + w); };
    const body = terms(r.text);
    for (const t of body) tf.set(t, (tf.get(t) || 0) + W.text);
    add(r.heading || '', W.heading);
    add(title, W.title);
    // A passage that holds an address or a phone number must be findable by "email" / "number"
    // even though it never uses those words.
    if (HAS_EMAIL.test(r.text)) add('email mail', W.heading);
    if (HAS_PHONE.test(r.text)) add('number phone helpline toll call', W.heading);
    const len = body.length + 4;
    total += len;
    idx.chunks.push({
      i, id: r.id, url: r.url, title, category: r.category, kind: r.kind, heading: r.heading || '', text: r.text, hash: r.text_hash,
      lastmod: r.lastmod || null, fetchedAt: r.fetched_at, len,
      stale: r.status === 'failed' || (r.last_success ? Date.now() - Date.parse(r.last_success) > staleMs : false),
    });
    for (const [t, f] of tf) {
      let p = idx.postings.get(t);
      if (!p) idx.postings.set(t, (p = []));
      p.push(i, f);
    }
  });
  idx.avgLen = rows.length ? total / rows.length : 1;
  for (const [t, p] of idx.postings) { idx.df.set(t, p.length / 2); idx.vocab.set(t, p.length / 2); }
  idx.conflicts = openConflictsByUrl();
  idx.builtAt = new Date().toISOString();
  loadVectors(idx);
  active = idx;
  return idx;
}

export function cleanTitle(t) {
  return String(t || '').split(/\s[|–—]\s/)[0].replace(/\s*-\s*AU Small Finance Bank.*$/i, '').trim();
}

/** Attach embedding vectors (if present for the configured model) to an index. */
export function loadVectors(idx = active) {
  if (config.retrieval.embeddings === 'off' || !idx.chunks.length) return false;
  const db = getDb();
  const model = config.retrieval.embeddingModel;
  const have = db.prepare('SELECT text_hash, dim, vec FROM embeddings WHERE model = ?').all(model);
  if (!have.length) return false;
  const dim = have[0].dim;
  const byHash = new Map(have.map((r) => [r.text_hash, r.vec]));
  const mat = new Float32Array(idx.chunks.length * dim);
  let n = 0;
  for (const c of idx.chunks) {
    const v = byHash.get(c.hash);
    if (!v) continue;
    mat.set(new Float32Array(v.buffer, v.byteOffset, dim), c.i * dim);
    c.hasVec = true; n++;
  }
  // only use dense retrieval when (nearly) the whole snapshot is embedded
  if (n / idx.chunks.length < 0.9) return false;
  idx.vectors = mat; idx.dim = dim; idx.vectorCoverage = n / idx.chunks.length;
  return true;
}

export function indexStats() {
  const i = active;
  return { snapshotId: i.snapshotId, corpusHash: i.corpusHash, pages: i.pages, chunks: i.chunks.length, terms: i.postings.size, dense: Boolean(i.vectors), vectorCoverage: i.vectorCoverage || 0, builtAt: i.builtAt, openConflicts: [...new Set([...i.conflicts.values()].flat().map((c) => c.id))].length };
}
