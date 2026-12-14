// SQLite storage (node:sqlite, WAL). One file holds the content store, the
// index snapshots, the audit trail and the versioned configuration.
//
// Content model
//   page_versions : immutable extracted content, keyed by (url, content_hash)
//   chunks        : retrievable units belonging to one page version
//   snapshots     : an index version = a manifest of (url -> page version)
//   settings      : pointer to the ACTIVE snapshot (rollback = move the pointer)
import { DatabaseSync } from 'node:sqlite';
import config from './config.js';

let db;

export function getDb(path = config.dbPath) {
  if (db) return db;
  db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    -- Every URL ever discovered, with its latest crawl state.
    CREATE TABLE IF NOT EXISTS urls (
      url TEXT PRIMARY KEY,
      sitemap TEXT,
      lastmod TEXT,
      status TEXT NOT NULL DEFAULT 'discovered', -- discovered|indexed|unchanged|excluded|redirected|duplicate|failed|removed|thin
      http_status INTEGER,
      reason TEXT,
      final_url TEXT,
      canonical TEXT,
      etag TEXT,
      last_modified TEXT,
      content_hash TEXT,
      simhash TEXT,
      duplicate_of TEXT,
      version_id INTEGER,
      first_seen TEXT,
      last_fetched TEXT,
      last_success TEXT,
      last_changed TEXT,
      fail_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS urls_status ON urls(status);

    CREATE TABLE IF NOT EXISTS page_versions (
      id INTEGER PRIMARY KEY,
      url TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      title TEXT,
      description TEXT,
      lang TEXT,
      category TEXT,
      lastmod TEXT,
      fetched_at TEXT NOT NULL,
      text_len INTEGER,
      blocks BLOB,                 -- deflated JSON of the extracted blocks
      UNIQUE(url, content_hash)
    );

    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY,
      version_id INTEGER NOT NULL REFERENCES page_versions(id) ON DELETE CASCADE,
      ord INTEGER NOT NULL,
      kind TEXT NOT NULL,          -- text | faq | table | list
      heading TEXT,                -- heading path, e.g. "Fees > Debit card"
      anchor TEXT,
      text TEXT NOT NULL,
      text_hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chunks_version ON chunks(version_id);
    CREATE INDEX IF NOT EXISTS chunks_hash ON chunks(text_hash);

    -- Embeddings are keyed by text hash so unchanged text is never re-embedded.
    CREATE TABLE IF NOT EXISTS embeddings (
      text_hash TEXT NOT NULL,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      vec BLOB NOT NULL,
      PRIMARY KEY (text_hash, model)
    );

    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY,
      created_at TEXT NOT NULL,
      run_id INTEGER,
      pages INTEGER,
      chunks INTEGER,
      corpus_hash TEXT,
      note TEXT
    );
    CREATE TABLE IF NOT EXISTS snapshot_pages (
      snapshot_id INTEGER NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      version_id INTEGER NOT NULL,
      PRIMARY KEY (snapshot_id, url)
    );

    CREATE TABLE IF NOT EXISTS crawl_runs (
      id INTEGER PRIMARY KEY,
      trigger TEXT NOT NULL,       -- schedule | admin | cli
      actor TEXT,
      status TEXT NOT NULL,        -- running | success | partial | failed | cancelled
      started_at TEXT NOT NULL,
      finished_at TEXT,
      stats TEXT,                  -- JSON counters
      error TEXT
    );
    CREATE TABLE IF NOT EXISTS crawl_events (
      id INTEGER PRIMARY KEY,
      run_id INTEGER NOT NULL,
      at TEXT NOT NULL,
      level TEXT NOT NULL,         -- info | warn | error
      url TEXT,
      message TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crawl_events_run ON crawl_events(run_id);

    -- Conflict register: two approved pages that disagree, or content gone stale.
    CREATE TABLE IF NOT EXISTS conflicts (
      id INTEGER PRIMARY KEY,
      kind TEXT NOT NULL,          -- value_mismatch | near_duplicate | outdated | stale
      fingerprint TEXT NOT NULL UNIQUE,
      subject TEXT NOT NULL,
      url_a TEXT NOT NULL,
      url_b TEXT,
      detail TEXT,                 -- JSON
      status TEXT NOT NULL DEFAULT 'open', -- open | resolved | ignored
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      resolved_by TEXT,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS conflicts_status ON conflicts(status);

    -- One row per answered turn. Question text is stored only after PII redaction.
    CREATE TABLE IF NOT EXISTS interactions (
      id TEXT PRIMARY KEY,
      at TEXT NOT NULL,
      session_id TEXT,
      lang TEXT,
      route TEXT,
      question TEXT,
      search_query TEXT,
      answer TEXT,
      citations TEXT,
      abstained INTEGER NOT NULL DEFAULT 0,
      blocked INTEGER NOT NULL DEFAULT 0,
      pii_types TEXT,
      evidence REAL,
      provider TEXT,
      cached INTEGER NOT NULL DEFAULT 0,
      tokens_in INTEGER NOT NULL DEFAULT 0,
      tokens_out INTEGER NOT NULL DEFAULT 0,
      cost_inr REAL NOT NULL DEFAULT 0,
      latency_ms INTEGER,
      timings TEXT,
      verifier TEXT,
      snapshot_id INTEGER,
      config_version INTEGER,
      feedback INTEGER,
      feedback_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS interactions_at ON interactions(at);

    CREATE TABLE IF NOT EXISTS config_versions (
      id INTEGER PRIMARY KEY,
      created_at TEXT NOT NULL,
      actor TEXT,
      note TEXT,
      body TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_audit (
      id INTEGER PRIMARY KEY,
      at TEXT NOT NULL,
      actor TEXT,
      action TEXT NOT NULL,
      detail TEXT
    );

    CREATE TABLE IF NOT EXISTS eval_runs (
      id INTEGER PRIMARY KEY,
      at TEXT NOT NULL,
      suite TEXT NOT NULL,
      summary TEXT NOT NULL
    );
  `);
  return db;
}

export const now = () => new Date().toISOString();

export function getSetting(key, fallback = null) {
  const r = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? JSON.parse(r.value) : fallback;
}
export function setSetting(key, value) {
  getDb().prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

export function tx(fn) {
  const d = getDb();
  d.exec('BEGIN IMMEDIATE');
  try {
    const r = fn(d);
    d.exec('COMMIT');
    return r;
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
}

export function audit(actor, action, detail) {
  getDb().prepare('INSERT INTO admin_audit(at, actor, action, detail) VALUES(?,?,?,?)')
    .run(now(), actor || 'system', action, detail ? JSON.stringify(detail) : null);
}

export function closeDb() {
  if (db) { db.close(); db = null; }
}
