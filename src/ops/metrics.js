// Operational metrics: in-process counters and latency histograms, exposed in
// Prometheus text format at /metrics and summarised for the admin dashboard.
// (In AWS the same numbers go to CloudWatch via the embedded metric format.)
import { getDb } from '../db.js';
import config from '../config.js';

const BUCKETS = [50, 100, 250, 500, 1000, 1500, 2500, 4000, 6000, 10000];
const counters = new Map();
const hist = { buckets: new Array(BUCKETS.length + 1).fill(0), sum: 0, count: 0 };
const recent = []; // sliding window of recent latencies for live percentiles
const started = Date.now();

function inc(name, labels = {}, by = 1) {
  const key = name + JSON.stringify(labels);
  const e = counters.get(key) || { name, labels, value: 0 };
  e.value += by; counters.set(key, e);
}

export const metrics = {
  count: (name, labels) => inc(`saathi_${name}_total`, labels),
  observe(res) {
    inc('saathi_turns_total', { route: res.route, lang: res.lang, provider: res.provider });
    if (res.abstained) inc('saathi_abstained_total', { lang: res.lang });
    if (res.blocked) inc('saathi_blocked_total', { route: res.route });
    if (res.cached) inc('saathi_cache_hits_total');
    inc('saathi_tokens_total', { dir: 'in' }, res.usage?.tokensIn || 0);
    inc('saathi_tokens_total', { dir: 'out' }, res.usage?.tokensOut || 0);
    const ms = res.latencyMs || 0;
    hist.buckets[BUCKETS.findIndex((b) => ms <= b) === -1 ? BUCKETS.length : BUCKETS.findIndex((b) => ms <= b)]++;
    hist.sum += ms; hist.count++;
    recent.push(ms); if (recent.length > 2000) recent.shift();
  },
  http(status) { inc('saathi_http_responses_total', { class: `${Math.floor(status / 100)}xx` }); },
  rateLimited() { inc('saathi_rate_limited_total'); },
  shed() { inc('saathi_load_shed_total'); },
};

export const percentile = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

export function prometheus(extra = {}) {
  const lines = [];
  const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  for (const e of counters.values()) {
    const l = Object.entries(e.labels).map(([k, v]) => `${k}="${esc(v)}"`).join(',');
    lines.push(`${e.name}${l ? `{${l}}` : ''} ${e.value}`);
  }
  let cum = 0;
  BUCKETS.forEach((b, i) => { cum += hist.buckets[i]; lines.push(`saathi_turn_latency_ms_bucket{le="${b}"} ${cum}`); });
  lines.push(`saathi_turn_latency_ms_bucket{le="+Inf"} ${hist.count}`, `saathi_turn_latency_ms_sum ${hist.sum}`, `saathi_turn_latency_ms_count ${hist.count}`);
  lines.push(`saathi_uptime_seconds ${Math.round((Date.now() - started) / 1000)}`);
  for (const [k, v] of Object.entries(extra)) if (Number.isFinite(v)) lines.push(`saathi_${k} ${v}`);
  return lines.join('\n') + '\n';
}

export function liveStats() {
  return { uptimeSec: Math.round((Date.now() - started) / 1000), turns: hist.count, p50: percentile(recent, 50), p95: percentile(recent, 95), p99: percentile(recent, 99) };
}

/** Dashboard aggregates from the audit trail. */
export function dashboard(hours = 24) {
  const db = getDb();
  const since = new Date(Date.now() - hours * 3600_000).toISOString();
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const tot = one(`SELECT COUNT(*) n, SUM(abstained) abst, SUM(blocked) blocked, SUM(cached) cached, AVG(latency_ms) avg_ms, SUM(cost_inr) cost, SUM(tokens_in) tin, SUM(tokens_out) tout,
    SUM(CASE WHEN feedback=1 THEN 1 ELSE 0 END) up, SUM(CASE WHEN feedback=-1 THEN 1 ELSE 0 END) down, SUM(CASE WHEN pii_types IS NOT NULL THEN 1 ELSE 0 END) pii,
    COUNT(DISTINCT session_id) sessions, AVG(evidence) evidence FROM interactions WHERE at >= ?`, since);
  const lat = all('SELECT latency_ms FROM interactions WHERE at >= ? AND cached = 0 ORDER BY latency_ms', since).map((r) => r.latency_ms);
  const n = tot.n || 0;
  // Infrastructure share per interaction is an explicit assumption, shown as such.
  const infraInr = Number(process.env.INFRA_COST_INR_PER_TURN || 0.45);
  return {
    windowHours: hours,
    totals: { turns: n, sessions: tot.sessions || 0, abstained: tot.abst || 0, blocked: tot.blocked || 0, cached: tot.cached || 0, piiRedacted: tot.pii || 0, thumbsUp: tot.up || 0, thumbsDown: tot.down || 0 },
    rates: { abstain: n ? (tot.abst || 0) / n : 0, blocked: n ? (tot.blocked || 0) / n : 0, cacheHit: n ? (tot.cached || 0) / n : 0, avgEvidence: tot.evidence || 0 },
    latency: { avg: Math.round(tot.avg_ms || 0), p50: percentile(lat, 50), p95: percentile(lat, 95), p99: percentile(lat, 99) },
    cost: { modelInr: Number((tot.cost || 0).toFixed(2)), tokensIn: tot.tin || 0, tokensOut: tot.tout || 0, modelInrPerTurn: n ? Number(((tot.cost || 0) / n).toFixed(4)) : 0, infraInrPerTurnAssumed: infraInr, estInrPerTurn: n ? Number(((tot.cost || 0) / n + infraInr).toFixed(3)) : infraInr, usdInr: config.llm.usdInr },
    byRoute: all('SELECT route, COUNT(*) n FROM interactions WHERE at >= ? GROUP BY route ORDER BY n DESC', since),
    byLang: all('SELECT lang, COUNT(*) n, AVG(latency_ms) avg_ms, SUM(abstained) abstained FROM interactions WHERE at >= ? GROUP BY lang ORDER BY n DESC', since),
    byProvider: all('SELECT provider, COUNT(*) n FROM interactions WHERE at >= ? GROUP BY provider ORDER BY n DESC', since),
    hourly: all("SELECT substr(at, 1, 13) hour, COUNT(*) n, SUM(abstained) abstained, AVG(latency_ms) avg_ms FROM interactions WHERE at >= ? GROUP BY hour ORDER BY hour", since),
    topSources: all(`SELECT json_extract(j.value, '$.url') url, COUNT(*) n FROM interactions i, json_each(i.citations) j WHERE i.at >= ? GROUP BY url ORDER BY n DESC LIMIT 10`, since),
    unanswered: all("SELECT at, lang, question FROM interactions WHERE at >= ? AND abstained = 1 AND route = 'information' ORDER BY at DESC LIMIT 25", since),
    live: liveStats(),
  };
}

/** Retention: the audit trail holds redacted text only, and only for N days. */
export function purgeOld() {
  const cutoff = new Date(Date.now() - config.privacy.retainDays * 86400_000).toISOString();
  return getDb().prepare('DELETE FROM interactions WHERE at < ?').run(cutoff).changes;
}
