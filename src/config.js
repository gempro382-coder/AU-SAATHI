// Central configuration. Everything is overridable by environment variable so
// the same build runs in dev / test / prod without code changes.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Minimal .env loader (no dependency). Real deployments inject env vars from
// AWS Secrets Manager / SSM instead of a file.
function loadDotEnv() {
  const p = join(ROOT, '.env');
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadDotEnv();

const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const num = (k, d) => (Number.isFinite(Number(env(k))) ? Number(env(k)) : d);
const bool = (k, d) => (env(k) === undefined ? d : /^(1|true|yes|on)$/i.test(env(k)));
const list = (k, d) => (env(k) ? env(k).split(',').map((s) => s.trim()).filter(Boolean) : d);

const DATA_DIR = resolve(ROOT, env('DATA_DIR', 'data'));
mkdirSync(DATA_DIR, { recursive: true });

// Admin key: taken from the environment in real deployments. For local runs a
// random key is generated once and kept in data/admin.key (never in the repo).
function adminKey() {
  if (env('ADMIN_API_KEY')) return env('ADMIN_API_KEY');
  const p = join(DATA_DIR, 'admin.key');
  if (existsSync(p)) return readFileSync(p, 'utf8').trim();
  const k = 'adm_' + randomBytes(24).toString('hex');
  writeFileSync(p, k, { mode: 0o600 });
  return k;
}

export const config = {
  env: env('APP_ENV', 'dev'), // dev | test | prod
  version: '1.0.0',
  apiVersion: 'v1',
  port: num('PORT', 8787),
  host: env('HOST', '127.0.0.1'),
  dataDir: DATA_DIR,
  dbPath: resolve(DATA_DIR, env('DB_FILE', 'saathi.db')),
  adminKey: adminKey(),
  // Origins allowed to embed the widget and call the public API.
  allowedOrigins: list('ALLOWED_ORIGINS', ['*']),

  crawl: {
    site: env('CRAWL_SITE', 'https://www.au.bank.in'),
    userAgent: env('CRAWL_USER_AGENT', 'Mozilla/5.0 (compatible; AUSaathiBot/1.0; +AU Bank AI Discovery Challenge prototype)'),
    robotsAgent: 'AUSaathiBot',
    concurrency: num('CRAWL_CONCURRENCY', 4),
    delayMs: num('CRAWL_DELAY_MS', 150), // per-worker pause between requests
    timeoutMs: num('CRAWL_TIMEOUT_MS', 30000),
    retries: num('CRAWL_RETRIES', 3),
    maxPages: num('CRAWL_MAX_PAGES', 0), // 0 = no cap
    maxBytes: num('CRAWL_MAX_BYTES', 6_000_000),
    intervalHours: num('CRAWL_INTERVAL_HOURS', 24),
    autoSchedule: bool('CRAWL_AUTO', true),
    staleAfterHours: num('STALE_AFTER_HOURS', 48), // not re-verified within this window
    outdatedAfterDays: num('OUTDATED_AFTER_DAYS', 730), // sitemap lastmod older than this
    snapshotsToKeep: num('SNAPSHOTS_TO_KEEP', 7),
    // Paths never fetched, even if they appear in the sitemap: secure channels,
    // forms that collect customer data, thank-you / consent endpoints.
    exclude: [
      '^/netbanking', '^/login', '^/apply-now', '^/thankyou', '^/thank-you', '^/consent-',
      '^/campaign/.*/thank', '/otp', '/verify-', '^/api/', '^/bin/', '^/content/dam/',
      '\\?(.*&)?(utm_|gclid|fbclid)',
    ],
  },

  retrieval: {
    bm25: { k1: 1.4, b: 0.72 },
    candidates: num('RETRIEVAL_CANDIDATES', 150),
    topK: num('RETRIEVAL_TOP_K', 8),
    // Answer contract: below this evidence score the assistant abstains.
    minEvidence: num('MIN_EVIDENCE', 0.45),
    weakEvidence: num('WEAK_EVIDENCE', 0.6),
    embeddings: env('EMBEDDINGS', 'local'), // local | off
    embeddingModel: env('EMBEDDING_MODEL', 'Xenova/multilingual-e5-small'),
  },

  llm: {
    // auto: bedrock -> anthropic -> extractive, whichever has credentials.
    provider: env('LLM_PROVIDER', 'auto'),
    bedrockModel: env('BEDROCK_MODEL_ID', 'anthropic.claude-haiku-5-5'),
    bedrockRegion: env('AWS_REGION', env('AWS_DEFAULT_REGION', 'ap-south-1')),
    anthropicModel: env('ANTHROPIC_MODEL', 'claude-haiku-5-5'),
    maxOutputTokens: num('LLM_MAX_TOKENS', 700),
    timeoutMs: num('LLM_TIMEOUT_MS', 20000),
    retries: num('LLM_RETRIES', 2),
    maxConcurrent: num('LLM_MAX_CONCURRENT', 16),
    // USD per 1M tokens, used only for the cost dashboard.
    price: { in: num('LLM_PRICE_IN', 0.10), out: num('LLM_PRICE_OUT', 0.50) },
    usdInr: num('USD_INR', 88),
  },

  limits: {
    perMinute: num('RATE_PER_MIN', 30),
    burst: num('RATE_BURST', 10),
    maxQuestionChars: num('MAX_QUESTION_CHARS', 600),
    maxTurns: num('MAX_TURNS', 20),
    sessionTtlMin: num('SESSION_TTL_MIN', 30),
    maxInFlight: num('MAX_IN_FLIGHT', 400), // load shedding threshold
    cacheTtlSec: num('CACHE_TTL_SEC', 900),
    cacheSize: num('CACHE_SIZE', 2000),
  },

  privacy: {
    retainDays: num('LOG_RETENTION_DAYS', 30),
  },
};

export default config;
