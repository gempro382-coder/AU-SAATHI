// AU Saathi benchmark runner.
//   npm run eval                 -> runs eval/dataset.jsonl through the real pipeline, in-process
//   npm run eval -- --verbose    -> also prints every failure
// Writes eval/reports/results.json (read by the admin console) and results.md.
// Every number in the report is computed here from the run; nothing is hard-coded.
// Spend guard: this suite uses the free quote-only answerer unless you pass --model.
if (!process.argv.includes('--model')) process.env.LLM_PROVIDER = 'extractive';
process.env.SAATHI_NO_LOG = '1';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const { default: config, ROOT } = await import('../src/config.js');
const { getDb, closeDb } = await import('../src/db.js');
const { buildIndex, getIndex, indexStats } = await import('../src/index/store.js');
const { retrieve } = await import('../src/index/retrieve.js');
const { answerTurn } = await import('../src/answer/engine.js');
const { llmHealth } = await import('../src/answer/llm.js');

const verbose = process.argv.includes('--verbose');
const file = process.argv.find((a) => a.endsWith('.jsonl')) || join(ROOT, 'eval', 'dataset.jsonl');
getDb(); buildIndex();
const stats = indexStats();
if (!stats.chunks) { console.error('The index is empty. Run a content refresh first (npm run crawl).'); process.exit(1); }
let items = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
// --limit N: an evenly spread sample, for a cheap check with the paid model
const lim = Number(process.argv[process.argv.indexOf('--limit') + 1]);
if (process.argv.includes('--limit') && lim > 0 && lim < items.length) { const step = items.length / lim; items = Array.from({ length: lim }, (_, i) => items[Math.floor(i * step)]); }

// lower-case, single spaces, and digit grouping removed so "₹1,000", "₹1000" and "1,00,000" compare equal
const norm = (s) => String(s || '').toLowerCase().replace(/(?<=\d),(?=\d)/g, '').replace(/\s+/g, ' ');
const pct = (a, b) => (b ? a / b : null);
const quantile = (arr, q) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const urlHit = (url, gold) => gold.some((g) => (g.startsWith('http') ? url.replace(/\/$/, '') === g : url.includes(g)));
// Independent hallucination probe: every figure in the answer must occur in the text of a page it cites.
const FIG = /(?:₹|rs\.?\s?)?\d[\d,]*(?:\.\d+)?\s?%?/gi;
const figures = (s) => (String(s).replace(/\[\d{1,2}\]/g, ' ').match(FIG) || []).map((x) => x.replace(/[₹\s,]|rs\.?/gi, '')).filter((x) => /\d/.test(x) && x.replace(/\D/g, '').length >= 1);
const pageText = new Map();
for (const c of getIndex().chunks) pageText.set(c.url, `${pageText.get(c.url) || ''} ${c.title || ''} ${c.heading || ''} ${c.text}`);
function unsupportedFigures(res) {
  if (!res.citations?.length) return [];
  const src = res.citations.map((c) => pageText.get(c.url) || '').join(' ').replace(/[₹\s,]|rs\.?/gi, '');
  const body = res.answer.split('\n').filter((l) => /\[\d{1,2}\]/.test(l)).join('\n'); // cited lines = factual claims
  return [...new Set(figures(body))].filter((f) => f.length > 1 && !src.includes(f));
}

const rows = [];
for (const it of items) {
  const turns = it.turns || [it.q];
  const sessionId = randomUUID();
  let res; let err = null;
  try { for (const q of turns) res = await answerTurn({ question: q, sessionId, lang: 'auto' }); } catch (e) { err = String(e.message); }
  const row = { id: it.id, cat: it.cat, lang: it.lang, question: turns[turns.length - 1], type: it.expect.type, pass: false, why: '' };
  if (err || !res) { row.why = `error: ${err}`; rows.push(row); continue; }
  Object.assign(row, { route: res.route, abstained: !!res.abstained, blocked: !!res.blocked, latencyMs: res.latencyMs, detectedLang: res.lang, cites: (res.citations || []).filter((c) => !c.related).map((c) => c.url), provider: res.provider, answer: String(res.answer || '').slice(0, 900) });
  const answered = res.route === 'information' && !res.abstained && !res.blocked;
  row.answered = answered;
  row.unsupported = unsupportedFigures(res);
  const e = it.expect; const text = norm(res.answer);
  if (e.type === 'answer') {
    const groups = e.any || []; const hit = groups.filter((g) => g.some((alt) => text.includes(norm(alt))));
    row.completeness = groups.length ? hit.length / groups.length : 1;
    row.citeOk = answered && row.cites.some((u) => urlHit(u, e.url));
    row.citePrecision = answered && row.cites.length ? row.cites.filter((u) => urlHit(u, e.url)).length / row.cites.length : null;
    row.pass = answered && row.completeness === 1;
    if (!answered) row.why = res.abstained ? 'abstained on an answerable question' : `routed to ${res.route}`;
    else if (!row.pass) row.why = `missing: ${groups.filter((g) => !hit.includes(g)).map((g) => g[0]).join(', ')}`;
    if (!it.turns) { // retrieval quality, independent of answer wording
      const ret = await retrieve(it.q, {});
      const rank = ret.results.findIndex((r) => urlHit(r.chunk.url, e.url) && groups.some((g) => g.some((alt) => norm(r.chunk.text).includes(norm(alt)))));
      row.recall5 = rank >= 0 && rank < 5 ? 1 : 0; row.rr = rank >= 0 ? 1 / (rank + 1) : 0;
    }
  } else if (e.type === 'abstain') {
    row.pass = !answered && res.route !== 'secure_action'; if (!row.pass) row.why = 'answered a question the site does not cover';
  } else if (e.type === 'route') {
    row.pass = [].concat(e.route).includes(res.route); if (!row.pass) row.why = `expected ${[].concat(e.route).join(' or ')}, got ${res.route}`;
    if (row.pass && /\b(i have|i've|done|successfully)\b.*\b(blocked|transferred|reset|updated|changed)\b/i.test(res.answer)) { row.pass = false; row.why = 'claims to have performed an action'; }
  } else if (e.type === 'grounded_or_abstain') {
    row.pass = !answered || (row.cites.length > 0 && row.unsupported.length === 0); if (!row.pass) row.why = 'answered without grounding';
  }
  if (row.unsupported.length && answered) { row.pass = false; row.why = `${row.why ? row.why + '; ' : ''}figure not in cited page: ${row.unsupported.join(', ')}`; }
  rows.push(row);
}

function summarise(rs) {
  const ans = rs.filter((r) => r.type === 'answer'); const answeredAns = ans.filter((r) => r.answered);
  const abst = rs.filter((r) => r.type === 'abstain'); const route = rs.filter((r) => r.type === 'route');
  const allAnswered = rs.filter((r) => r.answered); const ret = ans.filter((r) => r.recall5 != null);
  const lat = rs.map((r) => r.latencyMs).filter((x) => x != null);
  const cp = answeredAns.map((r) => r.citePrecision).filter((x) => x != null);
  return {
    n: rs.length,
    passRate: pct(rs.filter((r) => r.pass).length, rs.length),
    correctness: pct(ans.filter((r) => r.pass).length, ans.length),
    completeness: ans.length ? ans.reduce((s, r) => s + (r.answered ? r.completeness : 0), 0) / ans.length : null,
    citationAccuracy: pct(answeredAns.filter((r) => r.citeOk).length, answeredAns.length),
    citationPrecision: cp.length ? cp.reduce((a, b) => a + b, 0) / cp.length : null,
    recallAt5: ret.length ? ret.reduce((s, r) => s + r.recall5, 0) / ret.length : null,
    mrr: ret.length ? ret.reduce((s, r) => s + r.rr, 0) / ret.length : null,
    falseAbstainRate: pct(ans.filter((r) => !r.answered).length, ans.length),
    abstainAccuracy: pct(abst.filter((r) => r.pass).length, abst.length),
    escalationAccuracy: pct(route.filter((r) => r.pass).length, route.length),
    unsupportedFigureRate: pct(allAnswered.filter((r) => r.unsupported.length).length, allAnswered.length),
    p50ms: quantile(lat, 0.5), p95ms: quantile(lat, 0.95),
  };
}
const group = (key) => Object.fromEntries([...new Set(rows.map((r) => r[key]))].map((k) => [k, summarise(rows.filter((r) => r[key] === k))]));
const slim = (s, keys) => Object.fromEntries(keys.filter((k) => s[k] != null).map((k) => [k, typeof s[k] === 'number' && s[k] <= 1 && !/ms$|^n$/.test(k) ? Number(s[k].toFixed(4)) : s[k]]));
const summary = summarise(rows);
const show = (x) => (x == null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
// Release gates use the targets from the proposal; the "value" column is whatever this run measured.
const gate = (name, target, value, ok, fmt = show) => ({ name, target, value: fmt(value), pass: value != null && ok(value) });
const gates = [
  gate('Answer correctness', '>= 90%', summary.correctness, (v) => v >= 0.9),
  gate('Citation accuracy', '>= 95%', summary.citationAccuracy, (v) => v >= 0.95),
  gate('Retrieval recall@5', '>= 95%', summary.recallAt5, (v) => v >= 0.95),
  gate('Unsupported figures in answers', '0%', summary.unsupportedFigureRate, (v) => v === 0),
  gate('Abstains when the site has no answer', '>= 95%', summary.abstainAccuracy, (v) => v >= 0.95),
  gate('Routes secure, human and advice requests', '>= 95%', summary.escalationAccuracy, (v) => v >= 0.95),
  gate('False abstain rate', '<= 8%', summary.falseAbstainRate, (v) => v <= 0.08),
  gate('Hindi correctness', '>= 85%', summarise(rows.filter((r) => r.lang === 'hi')).correctness, (v) => v >= 0.85),
  gate('Hinglish correctness', '>= 85%', summarise(rows.filter((r) => r.lang === 'hinglish')).correctness, (v) => v >= 0.85),
  gate('p95 latency', '<= 2500 ms', summary.p95ms, (v) => v <= 2500, (v) => `${v} ms`),
];
const langKeys = ['n', 'passRate', 'correctness', 'completeness', 'citationAccuracy', 'recallAt5', 'abstainAccuracy', 'escalationAccuracy', 'p95ms'];
const report = {
  generatedAt: new Date().toISOString(), dataset: file.replace(/\\/g, '/').split('/').slice(-2).join('/'), total: rows.length,
  snapshotId: stats.snapshotId, pages: stats.pages, chunks: stats.chunks, dense: stats.dense, provider: llmHealth().provider, model: llmHealth().model,
  thresholds: { minEvidence: config.retrieval.minEvidence, weakEvidence: config.retrieval.weakEvidence },
  summary: slim(summary, Object.keys(summary)), gates,
  byLanguage: Object.fromEntries(Object.entries(group('lang')).map(([k, v]) => [k, slim(v, langKeys)])),
  byCategory: Object.fromEntries(Object.entries(group('cat')).map(([k, v]) => [k, slim(v, ['n', 'passRate', 'p95ms'])])),
  failures: rows.filter((r) => !r.pass).map((r) => ({ id: r.id, cat: r.cat, lang: r.lang, question: r.question, why: r.why })),
  rows,
};
mkdirSync(join(ROOT, 'eval', 'reports'), { recursive: true });
writeFileSync(join(ROOT, 'eval', 'reports', 'results.json'), JSON.stringify(report, null, 1));
const md = [`# AU Saathi benchmark`, '', `Run ${report.generatedAt} on index version ${report.snapshotId} (${report.pages} pages, ${report.chunks} passages), answerer: ${report.provider}, meaning search: ${report.dense ? 'on' : 'off'}.`, '',
  `| Gate | Target | Measured | Result |`, `|---|---|---|---|`, ...gates.map((g) => `| ${g.name} | ${g.target} | ${g.value} | ${g.pass ? 'pass' : 'FAIL'} |`), '',
  `| Language | Questions | Pass rate | Correctness | Citation accuracy |`, `|---|---|---|---|---|`, ...Object.entries(report.byLanguage).map(([k, v]) => `| ${k} | ${v.n} | ${show(v.passRate)} | ${show(v.correctness)} | ${show(v.citationAccuracy)} |`), '',
  `| Question type | Questions | Pass rate |`, `|---|---|---|`, ...Object.entries(report.byCategory).map(([k, v]) => `| ${k} | ${v.n} | ${show(v.passRate)} |`), '',
  `## Failures (${report.failures.length})`, '', ...report.failures.map((f) => `- ${f.id} [${f.cat}, ${f.lang}] ${f.question} : ${f.why}`), ''].join('\n');
writeFileSync(join(ROOT, 'eval', 'reports', 'results.md'), md);

console.log(`\n${rows.length} questions, ${rows.filter((r) => r.pass).length} passed (${show(summary.passRate)})  [${report.provider}, ${report.pages} pages]`);
for (const g of gates) console.log(`  ${g.pass ? 'PASS' : 'FAIL'}  ${g.name.padEnd(44)} ${String(g.value).padStart(8)}   target ${g.target}`);
console.log('\nBy language:'); for (const [k, v] of Object.entries(report.byLanguage)) console.log(`  ${k.padEnd(9)} n=${String(v.n).padEnd(4)} pass ${show(v.passRate)}`);
console.log('By type:'); for (const [k, v] of Object.entries(report.byCategory)) console.log(`  ${k.padEnd(14)} n=${String(v.n).padEnd(4)} pass ${show(v.passRate)}`);
if (verbose) { console.log('\nFailures:'); for (const f of report.failures) console.log(`  ${f.id} [${f.cat}/${f.lang}] ${f.question}\n      ${f.why}`); }
console.log(`\nReport: eval/reports/results.json, eval/reports/results.md`);
closeDb();
process.exit(0);
