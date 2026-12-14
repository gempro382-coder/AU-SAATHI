// The answer pipeline. One call = one customer turn.
//
//   sanitise -> PII redaction -> injection gate -> language -> intent route
//   -> contextualise -> retrieve (hybrid, multi-part) -> evidence gate
//   -> generate (model or extractive) -> verify -> output policy -> cite
//
// Every exit path returns the same response shape, and every turn is written
// to the audit trail with the redacted question only.
import { randomUUID } from 'node:crypto';
import config from '../config.js';
import { getDb, now } from '../db.js';
import { getIndex } from '../index/store.js';
import { retrieve, retrieveMulti } from '../index/retrieve.js';
import { analyseQuery, detectLanguage, contextualise, decompose, topicOf } from '../nlu/understand.js';
import { routeIntent } from '../nlu/router.js';
import { redact, hasQuestionLeft, scrubOutput } from '../safety/pii.js';
import { scanInput } from '../safety/injection.js';
import { composeExtractive, buildPrompt, SYSTEM_PROMPT, REWRITE_SYSTEM } from './compose.js';
import { verifyAnswer, outputPolicy } from './verifier.js';
import { streamText, completeText, llmAvailable, modelId, resolveProvider, costInr } from './llm.js';
import { t, channelLabel } from './i18n.js';
import { getRuntime } from '../ops/runtimeConfig.js';
import { metrics } from '../ops/metrics.js';

// ---------------------------------------------------------------------------
// Sessions (conversation context) and answer cache. In-process here; the same
// interface maps onto ElastiCache / DynamoDB when running more than one task.
// ---------------------------------------------------------------------------
const sessions = new Map();
const SESSION_MAX = 50_000;
export function getSession(id) {
  const ttl = config.limits.sessionTtlMin * 60_000;
  let s = id && sessions.get(id);
  if (s && Date.now() - s.touched > ttl) { sessions.delete(id); s = null; }
  if (!s) {
    s = { id: id && /^[\w-]{8,64}$/.test(id) ? id : randomUUID(), history: [], turns: 0, touched: Date.now(), lang: null };
    if (sessions.size >= SESSION_MAX) sessions.delete(sessions.keys().next().value);
    sessions.set(s.id, s);
  }
  s.touched = Date.now();
  return s;
}
setInterval(() => {
  const ttl = config.limits.sessionTtlMin * 60_000; const n = Date.now();
  for (const [k, s] of sessions) if (n - s.touched > ttl) sessions.delete(k);
}, 60_000).unref();
export const sessionCount = () => sessions.size;

const cache = new Map();
function cacheGet(key) {
  const e = cache.get(key);
  if (!e) return null;
  if (Date.now() > e.exp) { cache.delete(key); return null; }
  cache.delete(key); cache.set(key, e);
  return e.value;
}
function cacheSet(key, value) {
  cache.set(key, { value, exp: Date.now() + config.limits.cacheTtlSec * 1000 });
  if (cache.size > config.limits.cacheSize) cache.delete(cache.keys().next().value);
}
export const clearAnswerCache = () => cache.clear();

// ---------------------------------------------------------------------------
const clean = (s) => String(s ?? '').normalize('NFKC').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ').replace(/[​-‏‪-‮⁠﻿]/g, '').replace(/\s+/g, ' ').trim();

function actions(keys, lang) {
  const ch = getRuntime().channels;
  return keys.filter((k) => ch[k]?.href).map((k) => ({ id: k, label: channelLabel(k, lang), detail: ch[k].value || null, href: ch[k].href, kind: ch[k].href.startsWith('tel:') ? 'call' : 'link' }));
}

// Deep link to the cited sentence (text fragment), so "source" opens at the evidence.
function deepLink(url, text) {
  const firstLine = String(text).split('\n').map((l) => l.replace(/^(Q:|A:|-)\s*/, '').trim()).find((l) => l.length > 24) || '';
  const w = firstLine.split(/\s+/).slice(0, 7).join(' ').replace(/[,\-&]/g, ' ').replace(/\s+/g, ' ').trim();
  return w.length > 12 ? `${url}#:~:text=${encodeURIComponent(w)}` : url;
}

function toCitations(results, usedNs) {
  // renumber so the customer sees [1], [2], [3] in order of first use, one per page section
  const map = new Map(); const citations = [];
  for (const n of usedNs) {
    const r = results[n - 1];
    if (!r) continue;
    const c = r.chunk;
    const existing = citations.find((x) => x.url === c.url && x.section === (c.heading || ''));
    if (existing) { map.set(n, existing.n); continue; }
    const cn = citations.length + 1;
    map.set(n, cn);
    citations.push({
      n: cn, title: c.title || c.url, url: c.url, link: deepLink(c.url, c.text), section: c.heading || '',
      snippet: c.text.replace(/\s+/g, ' ').slice(0, 260), updated: c.lastmod ? c.lastmod.slice(0, 10) : null,
      checked: c.fetchedAt ? c.fetchedAt.slice(0, 10) : null, kind: c.kind, stale: Boolean(c.stale),
    });
  }
  return { citations, map };
}
const renumber = (text, map) => text.replace(/\[(\d{1,2})\]/g, (m, n) => (map.has(Number(n)) ? `[${map.get(Number(n))}]` : '')).replace(/(\[\d+\])(?:\s*\1)+/g, '$1');

function followUps(route, citations, lang) {
  const rt = getRuntime().widget;
  const base = rt.suggested[lang] || rt.suggested.en;
  return base.slice(0, 3);
}

/**
 * Answer one turn.
 * @param {{question:string, sessionId?:string, lang?:string, clientIp?:string, signal?:AbortSignal}} input
 * @param {{onMeta?:Function, onDelta?:Function}} [stream]  optional streaming callbacks
 */
export async function answerTurn(input, stream = {}) {
  const t0 = performance.now();
  const timings = {};
  const rt = getRuntime();
  const idx = getIndex();
  const id = 'tr_' + randomUUID().replace(/-/g, '').slice(0, 20);
  const session = getSession(input.sessionId);
  session.turns++;

  const base = {
    id, sessionId: session.id, route: 'information', lang: 'en', answer: '', citations: [], notices: [], actions: [], followUps: [],
    abstained: false, blocked: false, confidence: 0, grounded: true, provider: 'none', cached: false,
    snapshotId: idx.snapshotId, configVersion: rt.version,
  };
  const trace = { piiTypes: [], injection: null, searchQuery: null, usedContext: false, retrieved: [], verifier: null, tokensIn: 0, tokensOut: 0, rewrite: null };

  const finish = (res) => {
    res.latencyMs = Math.round(performance.now() - t0);
    res.timings = timings;
    const cost = costInr(trace.tokensIn, trace.tokensOut);
    res.usage = { tokensIn: trace.tokensIn, tokensOut: trace.tokensOut, costInr: Number(cost.toFixed(4)) };
    if (!res.cached || true) record(res, trace, redactedQuestion);
    metrics.observe(res);
    if (res.route !== 'smalltalk' && !res.blocked) {
      session.history.push({ q: redactedQuestion, a: res.answer.replace(/\[\d+\]/g, '').slice(0, 400), topic: trace.topic || (session.history.at(-1)?.topic ?? ''), route: res.route });
      if (session.history.length > 6) session.history.shift();
    }
    if (rt.answer.showDebug) res.debug = trace;
    return res;
  };
  const emitAll = (res) => { stream.onMeta?.({ id, sessionId: session.id, route: res.route, lang: res.lang }); if (res.answer) stream.onDelta?.(res.answer); return res; };

  // 0. sanitise ---------------------------------------------------------------
  let question = clean(input.question);
  let redactedQuestion = '';
  if (!question) return finish(emitAll({ ...base, route: 'smalltalk', answer: t('greeting', 'en'), followUps: followUps('smalltalk', [], 'en') }));
  const forced = ['en', 'hi', 'hinglish'].includes(input.lang) ? input.lang : null;
  let lang = forced || detectLanguage(question);
  if (!forced && session.lang && lang === 'en' && question.split(' ').length <= 3) lang = session.lang; // "and charges?" keeps the conversation's language
  base.lang = lang;
  if (question.length > config.limits.maxQuestionChars) {
    redactedQuestion = redact(question.slice(0, 200)).text + '…';
    return finish(emitAll({ ...base, blocked: true, route: 'rejected', answer: t('tooLong', lang) }));
  }
  if (session.turns > config.limits.maxTurns) {
    redactedQuestion = '[session turn limit]';
    return finish(emitAll({ ...base, route: 'human_help', answer: t('human', lang), actions: actions(['phone', 'contactPage'], lang), abstained: true }));
  }

  // 1. PII -------------------------------------------------------------------
  const pii = redact(question);
  redactedQuestion = pii.text;
  trace.piiTypes = pii.types;
  if (pii.secrets) base.notices.push({ type: 'pii', text: t('piiWarning', lang) });
  else if (pii.count) base.notices.push({ type: 'privacy', text: t('piiMasked', lang) });
  question = pii.text;

  // 2. injection / abuse gate ---------------------------------------------------
  const scan = scanInput(question);
  trace.injection = scan;
  if (scan.blocked) {
    return finish(emitAll({ ...base, blocked: true, route: 'refused', answer: t('injection', lang), followUps: followUps('refused', [], lang) }));
  }
  if (pii.secrets && !hasQuestionLeft(pii.text)) {
    return finish(emitAll({ ...base, route: 'secure_action', answer: t('piiOnly', lang), followUps: followUps('x', [], lang) }));
  }
  if (!forced) session.lang = lang;

  // 3. route -----------------------------------------------------------------
  const intent = routeIntent(question);
  base.route = intent.route;
  trace.intent = intent;
  if (intent.route === 'smalltalk') {
    return finish(emitAll({ ...base, answer: t(intent.kind, lang), followUps: followUps('smalltalk', [], lang) }));
  }
  if (intent.route === 'out_of_scope') {
    return finish(emitAll({ ...base, abstained: true, answer: t('outOfScope', lang), followUps: followUps('x', [], lang) }));
  }
  // A question about another bank must never be answered with AU's figures.
  if (intent.otherBank && intent.route === 'information' && !/\bau\b|ए\s?यू/i.test(question)) {
    return finish(emitAll({ ...base, abstained: true, answer: t('otherBank', lang), followUps: followUps('x', [], lang) }));
  }
  if (scan.abusive && question.split(' ').length <= 6) {
    return finish(emitAll({ ...base, route: 'refused', blocked: true, answer: t('abuse', lang) }));
  }
  stream.onMeta?.({ id, sessionId: session.id, route: intent.route, lang });

  // 4. standalone search query ----------------------------------------------
  const tq = performance.now();
  const ctx = contextualise(question, session.history, idx);
  let searchQuery = ctx.query;
  trace.usedContext = ctx.usedContext;
  const useModel = llmAvailable();
  if (useModel && (ctx.usedContext || lang !== 'en')) {
    try {
      const hist = session.history.slice(-2).map((h) => `Customer: ${h.q}\nAssistant: ${h.a.slice(0, 200)}`).join('\n');
      const rw = clean(await completeText({ system: REWRITE_SYSTEM, user: `${hist ? `<earlier_conversation>\n${hist}\n</earlier_conversation>\n` : ''}<message>${question.replace(/[<>]/g, ' ')}</message>`, maxTokens: 60, signal: input.signal, onUsage: (u) => { trace.tokensIn += u.in; trace.tokensOut += u.out; } })).replace(/^["']|["']$/g, '');
      // the rewrite is only a search query: bounded, plain, and re-scanned
      if (rw && rw !== 'NONE' && rw.length <= 160 && !scanInput(rw).blocked) { searchQuery = `${rw}`; trace.rewrite = rw; }
    } catch { /* deterministic contextualisation already in place */ }
  }
  trace.searchQuery = searchQuery;
  timings.understandMs = Math.round(performance.now() - tq);

  // 5. cache -----------------------------------------------------------------
  const cacheable = !pii.count && ctx.mode === 'none';
  const cacheKey = `${idx.snapshotId}|${rt.version}|${lang}|${intent.route}|${llmAvailable() ? 'm' : 'x'}|${searchQuery.toLowerCase()}`;
  if (cacheable) {
    const hit = cacheGet(cacheKey);
    if (hit) {
      trace.topic = hit._topic;
      const res = { ...hit, id, sessionId: session.id, cached: true, notices: [...base.notices, ...hit.notices.filter((n) => n.type !== 'pii')] };
      delete res._topic;
      stream.onDelta?.(res.answer);
      return finish(res);
    }
  }

  // 6. retrieve --------------------------------------------------------------
  let dec = decompose(searchQuery);
  const run = (q, d) => (d ? retrieveMulti(d.parts, { aspect: d.comparison ? 'eligibility average monthly balance fees charges' : undefined }) : retrieve(q, {}));
  let ret = await run(searchQuery, dec);
  // Ambiguous follow-up: read it both ways and keep the reading the website
  // supports better. A fresh question must not inherit the previous topic.
  if (ctx.mode === 'maybe' && !trace.rewrite) {
    const alone = await run(ctx.standalone, decompose(ctx.standalone));
    if (alone.evidence >= rt.answer.weakEvidence || alone.evidence >= ret.evidence - 0.05) {
      ret = alone; searchQuery = ctx.standalone; dec = decompose(ctx.standalone); trace.usedContext = false; trace.searchQuery = searchQuery;
    }
  }
  timings.retrieveMs = ret.timings.retrieveMs;
  const results = ret.results.slice(0, config.retrieval.topK);
  trace.retrieved = results.map((r) => ({ url: r.chunk.url, heading: r.chunk.heading, score: Number(r.score.toFixed(3)), evidence: Number(r.evidence.toFixed(3)) }));
  trace.topic = topicOf(ret.analysis, results.slice(0, 1).map((r) => r.chunk.title));
  const evidence = ret.evidence;
  base.confidence = Number(evidence.toFixed(2));

  const routeActions = intent.route === 'human_help'
    ? actions(intent.urgent ? ['phone', 'cardsPhone', 'complaintPage', 'contactPage'] : ['phone', 'complaintPage', 'contactPage', 'branchLocator'], lang)
    : intent.route === 'secure_action' ? actions(intent.urgent ? ['phone', 'cardsPhone', 'app', 'netBanking'] : ['app', 'netBanking', 'videoBanking', 'phone'], lang) : [];
  const routeLead = intent.route === 'human_help' ? (intent.urgent ? `${t('urgent', lang)}` : t('human', lang)) : intent.route === 'secure_action' ? (intent.urgent ? `${t('urgent', lang)}\n\n${t('secure', lang)}` : t('secure', lang)) : '';

  // 7. evidence gate: abstain -----------------------------------------------
  const minEvidence = rt.answer.minEvidence;
  const abstain = (extra = {}) => {
    const near = results.slice(0, 2).filter((r) => r.evidence >= minEvidence * 0.6);
    const { citations } = toCitations(results, near.map((_, i) => i + 1));
    const isRouted = Boolean(routeLead);
    const text = isRouted ? routeLead : `${intent.otherBank ? t('otherBank', lang) + ' ' : ''}${t('notFound', lang)}\n\n${t('notFoundNext', lang)}`;
    const res = { ...base, abstained: !isRouted, grounded: true, answer: text, citations: isRouted ? [] : citations.map((c) => ({ ...c, related: true })), actions: isRouted ? routeActions : actions(['contactPage', 'phone', 'branchLocator'], lang), followUps: followUps('x', [], lang), provider: 'none', ...extra };
    stream.onDelta?.(res.answer);
    return finish(res);
  };
  // On routed turns website content is a bonus: only add it when it clearly applies.
  if (!results.length || evidence < (routeLead ? Math.max(minEvidence, rt.answer.weakEvidence + 0.1) : minEvidence)) return abstain();

  // 8. generate + verify ------------------------------------------------------
  const passages = results.map((r, i) => ({ n: i + 1, title: r.chunk.title, heading: r.chunk.heading, text: r.chunk.text, updated: r.chunk.lastmod ? r.chunk.lastmod.slice(0, 10) : null }));
  let body = ''; let provider = 'extractive'; let verdict = null;
  const tg = performance.now();
  let streamedLead = false;
  const lead = routeLead ? routeLead + '\n\n' + t('secureInfo', lang) + '\n' : '';

  if (useModel) {
    try {
      const prompt = buildPrompt({ question, searchQuery, passages, lang, route: intent.route, history: session.history.slice(-2), comparison: Boolean(dec?.comparison) });
      let buf = ''; let raw = ''; let emitted = '';
      // Sentence-level streaming: a line reaches the customer only after it has
      // passed the verifier, so nothing unverified is ever displayed.
      const flushLines = (final) => {
        const cut = final ? buf.length : buf.lastIndexOf('\n') + 1;
        if (cut <= 0) return;
        const ready = buf.slice(0, cut); buf = buf.slice(cut);
        if (/NOT_FOUND/.test(raw)) return;
        const v = verifyAnswer(ready, passages, { lang });
        const safe = outputPolicy(v.text).text;
        if (safe) {
          if (!streamedLead && lead) { stream.onDelta?.(lead); streamedLead = true; }
          stream.onDelta?.((emitted ? '\n' : '') + safe); emitted += (emitted ? '\n' : '') + safe;
        }
      };
      for await (const d of streamText({ system: SYSTEM_PROMPT, user: prompt, signal: input.signal, onUsage: (u) => { trace.tokensIn += u.in; trace.tokensOut += u.out; } })) {
        raw += d; buf += d;
        if (raw.length > 20 || !'NOT_FOUND'.startsWith(raw.trim())) flushLines(false);
      }
      flushLines(true);
      provider = resolveProvider();
      if (/^\s*NOT_FOUND\s*$/.test(raw) || (/NOT_FOUND/.test(raw) && !emitted)) {
        timings.generateMs = Math.round(performance.now() - tg);
        trace.verifier = { modelAbstained: true };
        return abstain({ provider });
      }
      verdict = verifyAnswer(raw.replace(/NOT_FOUND/g, ''), passages, { lang });
      body = emitted; // exactly what was streamed
      verdict.text = emitted;
      verdict.used = [...new Set([...emitted.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
      verdict.ok = verdict.used.length > 0;
    } catch (e) {
      trace.modelError = String(e.message || e).slice(0, 200);
      metrics.count('llm_fallback');
      body = ''; verdict = null;
    }
  }
  if (!body && !streamedLead) {
    const ex = composeExtractive({ results, analysis: ret.analysis, analyses: ret.analyses, lang, comparison: Boolean(dec?.comparison), parts: dec?.parts });
    verdict = verifyAnswer(ex.text, passages, { lang: 'en' });
    const pol = outputPolicy(verdict.text);
    body = pol.text; provider = 'extractive';
    // after "General information from the website:" a second "Here's what the website says:" is noise
    if (routeLead) for (const k of ['lead', 'compareLead']) { const l = t(k, lang); if (body.startsWith(l)) body = body.slice(l.length).trimStart(); }
    verdict.ok = verdict.ok && Boolean(body);
    // "What is the rate / fee / limit?" is only answered by a figure. Quoting
    // "attractive interest rates" would look like an answer and is not one.
    if (verdict.ok && !routeLead && !dec && !answersFigure([...ret.analysis.terms.keys()], body)) { verdict.ok = false; trace.noFigure = true; }
    if (verdict.ok) { stream.onDelta?.(lead + body); streamedLead = true; }
  }
  timings.generateMs = Math.round(performance.now() - tg);
  trace.verifier = verdict ? { claims: verdict.claims, unsupported: verdict.unsupported, dropped: verdict.dropped.slice(0, 5), supportRate: Number(verdict.supportRate.toFixed(3)) } : null;
  if (!verdict || !verdict.ok) return abstain({ provider });

  // 9. assemble ---------------------------------------------------------------
  const scrub = scrubOutput(body);
  if (scrub.leaked) metrics.count('output_pii_scrubbed');
  const { citations, map } = toCitations(results, verdict.used);
  const maxC = rt.answer.maxCitations;
  let answer = renumber(scrub.text, map);
  // Every source a kept sentence relies on is shown. Capping the list used to strip the marker
  // from sentences that cited a 4th or 5th source, leaving verified claims looking uncited.
  // maxCitations now only limits how many passages the composer may draw on, never what is displayed.
  void maxC;
  const shown = citations;

  const notices = [...base.notices];
  const usedUrls = new Set(shown.map((c) => c.url));
  const conflicts = [...usedUrls].flatMap((u) => idx.conflicts.get(u) || []);
  if (conflicts.length) notices.push({ type: 'conflict', text: t('conflict', lang), detail: conflicts.slice(0, 2).map((c) => ({ subject: c.subject, pages: [c.url_a, c.url_b] })) });
  if (shown.some((c) => c.stale)) notices.push({ type: 'stale', text: t('stale', lang) });
  if (intent.route === 'advice') notices.push({ type: 'advice', text: t('advice', lang) });
  else if (/%|₹|\brs\.?\b|interest|charge|fee|ब्याज|शुल्क/i.test(answer)) notices.push({ type: 'rates', text: t('rates', lang) });
  if (evidence < rt.answer.weakEvidence && !routeLead) notices.push({ type: 'weak', text: t('weak', lang) });
  if (lang !== 'en' && provider === 'extractive') notices.push({ type: 'language', text: t('sourceLanguageNote', lang) });
  if (intent.otherBank) notices.push({ type: 'scope', text: t('otherBank', lang) });

  const res = {
    ...base, answer: lead + answer, citations: shown, notices, actions: routeActions.length ? routeActions : (intent.route === 'advice' ? actions(['videoBanking', 'branchLocator'], lang) : []),
    followUps: followUps(intent.route, shown, lang), provider, model: provider === 'extractive' ? null : modelId(), confidence: Number(evidence.toFixed(2)),
  };
  if (cacheable) cacheSet(cacheKey, { ...res, _topic: trace.topic });
  // the streamed text carried pre-renumbering citations; the final event carries the canonical answer
  return finish(res);
}

// ---------------------------------------------------------------------------
// Audit trail
// ---------------------------------------------------------------------------
// What kind of figure a question asks for, and what a line must contain to supply it.
const FIGURE_KINDS = [
  { ask: /^(rate|roi|percent|percentage)$/, has: /\d(\.\d+)?\s?%|\bp\.?\s?a\b|per annum/i },
  { ask: /^(fee|charge|cost|price|penalty|rent|rental)$/, has: /\b(fees?|charges?|cost|price|penalty|penal|rent|rentals?)\b/i },
  { ask: /^(limit)$/, has: /\blimits?\b/i },
  { ask: /^(emi)$/, has: /\bemi\b/i },
  { ask: /^(tenure)$/, has: /\b(days?|months?|years?|tenures?)\b/i },
];
function answersFigure(queryTerms, body) {
  const kinds = FIGURE_KINDS.filter((k) => queryTerms.some((t) => k.ask.test(t)));
  if (!kinds.length) return true;
  const lines = body.split('\n').filter((l) => /\[\d{1,2}\]/.test(l)).map((l) => l.replace(/\[\d{1,2}\]/g, ''));
  const quantity = /\d|\b(nil|zero|free|no|waived|none)\b/i;
  if (lines.some((l) => quantity.test(l) && kinds.some((k) => k.has.test(l)))) return true;
  // a price list: "Annual Locker Rent in INR:" followed by rows of bare amounts
  return kinds.some((k) => k.has.test(body)) && lines.some((l) => /(₹|\brs\.?|\binr)\s?\d|\b\d{3,}\b|\d\s?%/i.test(l));
}
let insertStmt = null;
function record(res, trace, redactedQuestion) {
  if (process.env.SAATHI_NO_LOG === '1') return; // benchmark runs must not pollute the usage log
  try {
    insertStmt ||= getDb().prepare(`INSERT INTO interactions(id, at, session_id, lang, route, question, search_query, answer, citations, abstained, blocked, pii_types, evidence,
      provider, cached, tokens_in, tokens_out, cost_inr, latency_ms, timings, verifier, snapshot_id, config_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    insertStmt.run(res.id, now(), res.sessionId, res.lang, res.route, String(redactedQuestion).slice(0, 700), trace.searchQuery ? redact(trace.searchQuery).text.slice(0, 300) : null,
      res.answer.slice(0, 4000), JSON.stringify(res.citations.map((c) => ({ n: c.n, url: c.url, section: c.section }))), res.abstained ? 1 : 0, res.blocked ? 1 : 0,
      trace.piiTypes.join(',') || null, res.confidence, res.provider, res.cached ? 1 : 0, trace.tokensIn, trace.tokensOut, res.usage.costInr, res.latencyMs,
      JSON.stringify(res.timings), trace.verifier ? JSON.stringify(trace.verifier) : null, res.snapshotId, res.configVersion);
  } catch (e) { metrics.count('audit_write_failed'); }
}

export function recordFeedback(id, rating, reason) {
  const r = getDb().prepare('UPDATE interactions SET feedback=?, feedback_reason=? WHERE id=?')
    .run(rating > 0 ? 1 : -1, reason ? redact(String(reason)).text.slice(0, 300) : null, id);
  return r.changes > 0;
}
