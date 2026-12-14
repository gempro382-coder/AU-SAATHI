// Dense embeddings with a small multilingual model that runs locally (ONNX,
// CPU). Multilingual vectors are what let a Hindi or Hinglish question land
// on an English page. In AWS this module is the seam for Titan Embeddings v2.
//
// Everything here degrades gracefully: if the model cannot be loaded the
// system runs on lexical retrieval alone and reports dense=false.
import config from '../config.js';
import { getDb, tx, getSetting } from '../db.js';

let extractorPromise = null;
let failed = null;

async function extractor() {
  if (failed) throw failed;
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = `${config.dataDir}/models`;
      return pipeline('feature-extraction', config.retrieval.embeddingModel, { dtype: 'q8' });
    })().catch((e) => { failed = e; extractorPromise = null; throw e; });
  }
  return extractorPromise;
}

export const embeddingsEnabled = () => config.retrieval.embeddings !== 'off' && !failed;

async function embed(texts, prefix) {
  const ex = await extractor();
  const out = await ex(texts.map((t) => prefix + t.slice(0, 1200)), { pooling: 'mean', normalize: true });
  const dim = out.dims[1];
  return { dim, data: out.data };
}

const qCache = new Map();
/** Embed a query (LRU-cached). Returns null when dense retrieval is unavailable. */
export async function embedQuery(text) {
  if (!embeddingsEnabled()) return null;
  const key = text.toLowerCase();
  if (qCache.has(key)) { const v = qCache.get(key); qCache.delete(key); qCache.set(key, v); return v; }
  try {
    const { data, dim } = await embed([text], 'query: ');
    const v = new Float32Array(data.slice(0, dim));
    qCache.set(key, v);
    if (qCache.size > 500) qCache.delete(qCache.keys().next().value);
    return v;
  } catch { return null; }
}

/** Embed every chunk of the active snapshot that has no vector yet. */
export async function embedMissing({ onProgress, batch = 24, signal } = {}) {
  if (config.retrieval.embeddings === 'off') return { embedded: 0, skipped: 'embeddings disabled' };
  const db = getDb();
  const snap = getSetting('active_snapshot');
  if (!snap) return { embedded: 0 };
  const model = config.retrieval.embeddingModel;
  const rows = db.prepare(`SELECT DISTINCT c.text_hash, c.heading, c.text FROM snapshot_pages sp JOIN chunks c ON c.version_id = sp.version_id
    WHERE sp.snapshot_id = ? AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.text_hash = c.text_hash AND e.model = ?)`).all(snap, model);
  const ins = db.prepare('INSERT OR REPLACE INTO embeddings(text_hash, model, dim, vec) VALUES(?,?,?,?)');
  let done = 0;
  for (let i = 0; i < rows.length; i += batch) {
    if (signal?.aborted) break;
    const part = rows.slice(i, i + batch);
    const { data, dim } = await embed(part.map((r) => (r.heading ? r.heading + '\n' : '') + r.text), 'passage: ');
    tx(() => part.forEach((r, j) => ins.run(r.text_hash, model, dim, Buffer.from(new Float32Array(data.slice(j * dim, (j + 1) * dim)).buffer))));
    done += part.length;
    onProgress?.(done, rows.length);
  }
  return { embedded: done, total: rows.length, model };
}
