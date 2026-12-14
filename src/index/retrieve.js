// Hybrid retrieval: BM25 (exact product names, codes, rates) + dense vectors
// (meaning, cross-language) fused with reciprocal-rank fusion, then reranked
// with evidence features. The top score doubles as the "evidence" value the
// answer contract uses to decide between answering and abstaining.
import config from '../config.js';
import { getIndex, HAS_EMAIL, HAS_PHONE } from './store.js';
import { embedQuery } from './embed.js';
import { analyseQuery } from '../nlu/understand.js';
import { terms as tok } from '../nlu/text.js';

let bmBuf = null;
// Per-passage features that do not depend on the question are computed once and kept.
const featCache = new WeakMap();
function features(c) {
  let f = featCache.get(c);
  if (f) return f;
  const isHome = /^https?:\/\/[^/]+\/?$/.test(c.url);
  const bodyTokens = tok(c.text, { dropStop: true });
  f = {
    bodyTokens, body: new Set(bodyTokens),
    head: new Set(tok(isHome ? `${c.heading}` : `${c.heading} ${c.title}`)),
    leaf: tok((c.heading || c.title).split(' > ').pop(), { dropStop: true }),
    slug: tok((c.url.split(/[?#]/)[0].split('/').filter(Boolean).pop() || '').replace(/[-_]/g, ' '), { dropStop: true }).filter((t) => t !== 'au' && t !== 'bank'),
    faqQ: c.kind === 'faq' ? new Set(tok((c.text.match(/^Q:\s*([^\n]*)/) || [])[1] || '', { dropStop: true })) : null,
    hasEmail: /[a-z0-9._-]+@[a-z0-9-]+\.[a-z]/i.test(c.text),
    hasPhone: /\b1[89]00[ -]?\d{3,4}[ -]?\d{3,5}\b|\+91[ -]?\d{2,4}[ -]?\d{6,8}/.test(c.text),
  };
  if (f.hasEmail) { f.body.add('email'); f.body.add('mail'); }
  if (f.hasPhone) for (const v of ['number', 'phone', 'helpline', 'call', 'toll']) f.body.add(v);
  if (/(₹|\brs\.?)\s?\d/i.test(c.text)) f.body.add('amount');
  if (/\d\s?%/.test(c.text)) { f.body.add('rate'); f.body.add('percent'); }
  featCache.set(c, f);
  return f;
}

function bm25(idx, qterms, limit) {
  const { k1, b } = config.retrieval.bm25;
  const N = idx.chunks.length;
  if (!bmBuf || bmBuf.length < N) bmBuf = new Float32Array(N);
  const scores = bmBuf; const touched = [];
  for (const [t, w] of qterms) {
    const p = idx.postings.get(t);
    if (!p) continue;
    const df = p.length / 2;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (let k = 0; k < p.length; k += 2) {
      const c = idx.chunks[p[k]]; const tf = p[k + 1];
      const s = idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * c.len / idx.avgLen)) * w;
      const id = p[k]; if (scores[id] === 0) touched.push(id); scores[id] += s;
    }
  }
  // keep only the best `limit` without sorting every matching passage
  let out = [];
  let floor = 0;
  for (const id of touched) {
    const s = scores[id]; scores[id] = 0;
    if (out.length < limit * 4 || s > floor) { out.push([id, s]); if (out.length >= limit * 8) { out.sort((a, b2) => b2[1] - a[1]); out.length = limit; floor = out[limit - 1][1]; } }
  }
  return out.sort((a, b2) => b2[1] - a[1]).slice(0, limit);
}

function dense(idx, qvec, limit) {
  if (!idx.vectors || !qvec || qvec.length !== idx.dim) return [];
  const { vectors, dim } = idx; const n = idx.chunks.length;
  const top = [];
  let min = -1;
  for (let i = 0; i < n; i++) {
    // dot product, 8 lanes at a time: this scan is the hot loop of every uncached question
    let o = i * dim; let d = 0; let s0 = 0; let s1 = 0; let s2 = 0; let s3 = 0;
    for (; d + 8 <= dim; d += 8, o += 8) {
      s0 += vectors[o] * qvec[d] + vectors[o + 4] * qvec[d + 4];
      s1 += vectors[o + 1] * qvec[d + 1] + vectors[o + 5] * qvec[d + 5];
      s2 += vectors[o + 2] * qvec[d + 2] + vectors[o + 6] * qvec[d + 6];
      s3 += vectors[o + 3] * qvec[d + 3] + vectors[o + 7] * qvec[d + 7];
    }
    for (; d < dim; d++, o++) s0 += vectors[o] * qvec[d];
    const s = s0 + s1 + s2 + s3;
    if (top.length < limit) { top.push([i, s]); if (top.length === limit) { top.sort((a, b) => b[1] - a[1]); min = top[limit - 1][1]; } } else if (s > min) {
      top[limit - 1] = [i, s]; top.sort((a, b) => b[1] - a[1]); min = top[limit - 1][1];
    }
  }
  return top.sort((a, b) => b[1] - a[1]);
}

const idfOf = (idx, t) => { const df = idx.df.get(t) || 0; return Math.log(1 + (idx.chunks.length - df + 0.5) / (df + 0.5)); };

// Official product / support / rates pages outrank marketing and blog copy
// when the evidence is otherwise equal.
function sourcePrior(c) {
  // Two thirds of the site is blog posts. They explain concepts well but are dated and
  // generic ("rates vary from lender to lender"); the product, rates and support pages are
  // where the bank states its own current terms.
  if (c.category === 'blog' || /^(glossary|research|media|news|investment\/note|investors|reports|about-us|careers|sustainability)/.test(c.category)) return -0.16;
  if (/^(campaign|campaigns|offer|offers|brand-campaign|events)/.test(c.category)) return -0.08;
  if (/^(interest-rates?|service-fee|support|faq|tnc|terms)/.test(c.category)) return 0.05;
  return 0;
}

/**
 * @param {string} query standalone search query
 * @param {{lang?:string, topK?:number, analysis?:object}} opts
 */
export async function retrieve(query, opts = {}) {
  const idx = getIndex();
  const t0 = performance.now();
  const analysis = opts.analysis || analyseQuery(query, idx, opts.lang);
  const topK = opts.topK || config.retrieval.topK;
  if (!idx.chunks.length) return { results: [], evidence: 0, analysis, timings: { retrieveMs: 0 }, dense: false };

  const lexical = bm25(idx, analysis.terms, config.retrieval.candidates);
  // e5 was trained on natural sentences: embed the customer's wording, with the
  // English gloss appended so Hinglish lands near the English passage.
  const qvec = idx.vectors ? await embedQuery(analysis.lang === 'en' ? query : `${query} (${analysis.english})`) : null;
  const semantic = dense(idx, qvec, config.retrieval.candidates);

  // reciprocal-rank fusion
  const fused = new Map();
  const K = 60;
  lexical.forEach(([i, s], r) => fused.set(i, { i, rrf: 1 / (K + r + 1), bm: s, cos: 0 }));
  semantic.forEach(([i, s], r) => {
    const f = fused.get(i) || fused.set(i, { i, rrf: 0, bm: 0, cos: 0 }).get(i);
    f.rrf += 1 / (K + r + 1); f.cos = s;
  });

  // rerank features
  const core = analysis.core.length ? analysis.core : [...analysis.terms.keys()];
  const coreIdf = core.map((t) => [t, Math.max(0.2, idfOf(idx, t))]);
  const idfSum = coreIdf.reduce((a, [, v]) => a + v, 0) || 1;
  const bmMax = lexical.length ? lexical[0][1] : 1;
  const coreSet = new Set(core);
  const AU_EMAIL = /@(aubank\.in|au\.bank\.in)\b/i;
  const wantsEmail = core.some((t) => t === 'email' || t === 'mail');
  const wantsPhone = core.some((t) => t === 'helpline' || t === 'toll' || t === 'phone') || (coreSet.has('number') && ['care', 'contact', 'customer', 'call', 'support', 'service'].some((t) => coreSet.has(t)));
  const wantsRate = coreSet.has('rate') || (coreSet.has('interest') && !core.some((t) => /^(calcul|formula)/.test(t)));
  const wantsAmount = !wantsEmail && !wantsPhone && core.some((t) => /^(fee|charg|rent|amount|cost|price|penalt)/.test(t));
  const wantsHow = /\b(how (do|can|to|should)|kaise|kese|kaisey|tarika|process|steps?)\b|कैसे|तरीका|प्रक्रिया/i.test(query);
  const wantsBulk = /\b(bulk|crores?|cr)\b|करोड़/i.test(query);
  const cand = [...fused.values()].map((f) => {
    const c = idx.chunks[f.i];
    // tokens, heading, page name and "has an address / phone / rate" flags: computed once per passage
    const ft = features(c);
    const { bodyTokens, head } = ft;
    // an address IS the "email address" the customer asked for
    const body = wantsEmail && ft.hasEmail ? new Set(ft.body).add('address') : ft.body;
    const alias = new Map();
    let cov = 0; let headCov = 0;
    for (const [t, w] of coreIdf) {
      if (body.has(t) || head.has(t)) cov += w;
      // the page may use a synonym ("helpline" -> "toll-free", "contact")
      else { const s = (analysis.syn?.get(t) || []).find((x) => body.has(x) || head.has(x)); if (s) { cov += w * 0.85; alias.set(s, t); } }
      if (head.has(t)) headCov += w;
    }
    cov /= idfSum; headCov /= idfSum;
    // Proximity: matching words scattered across a passage are weak evidence;
    // "home loan" + "processing fee" should sit together. A pair counts when
    // both terms fall within a 6-token window, or one of them is the section's
    // own heading (the passage is then *about* it).
    let prox = 1;
    if (core.length >= 2) {
      const pos = new Map();
      bodyTokens.forEach((t0, i) => { const t = coreSet.has(t0) ? t0 : alias.get(t0); if (t) (pos.get(t) || pos.set(t, []).get(t)).push(i); });
      let ok = 0;
      for (let k = 0; k < core.length - 1; k++) {
        const a = core[k]; const b2 = core[k + 1];
        const pa = pos.get(a); const pb = pos.get(b2);
        if ((head.has(a) && (pb || head.has(b2))) || (head.has(b2) && pa)) { ok++; continue; }
        if (pa && pb && pa.some((x) => pb.some((y) => Math.abs(x - y) <= 6))) ok++;
      }
      prox = ok / (core.length - 1);
    }
    cov *= 0.55 + 0.45 * prox;
    // words the whole corpus has never seen cannot be supported by any passage
    const unk = analysis.unknown?.length || 0;
    if (unk) cov *= 1 - 0.6 * (unk / (unk + core.length));
    // A section whose heading is fully named by the question is the best match
    // ("AU Royale Savings Account" beats "...for Chartered Accountants").
    const leaf = ft.leaf;
    const headPrecision = leaf.length ? leaf.filter((t) => coreSet.has(t)).length / leaf.length : 0;
    // e5 cosine lives in roughly [0.70, 0.92]: rescale to [0,1]
    const sem = qvec ? Math.max(0, Math.min(1, (f.cos - 0.76) / 0.14)) : null;
    const lex = Math.min(1, f.bm / (bmMax || 1));
    // Meaning search may only add evidence (a paraphrase the keywords missed); it
    // never lowers the evidence of a passage the keywords already support.
    const lexEvidence = 0.72 * cov + 0.18 * headCov + 0.10 * lex;
    let evidence = sem === null ? lexEvidence : Math.max(lexEvidence, 0.46 * cov + 0.12 * headCov + 0.34 * sem + 0.08 * lex);
    // A specific number in the question ("444 days", "form 15G") that the passage
    // never mentions means the passage is about something else.
    if (core.some((t) => /^\d{3,}$/.test(t) && !body.has(t) && !head.has(t))) evidence *= 0.6;
    // "What is the e-mail / helpline number?" is answered only by a passage that contains one.
    // ...and it must be the bank's own. Insurance and partner pages carry the partner's
    // address and helpline in their disclaimers; those are never "AU customer care".
    const partner = /\b(irdai|uin\s?:|insurance (company|co\.?) (limited|ltd)|registered office)\b/i.test(c.text);
    if (wantsEmail && (!AU_EMAIL.test(c.text) || partner)) evidence *= 0.45;
    if (wantsPhone && (!HAS_PHONE.test(c.text) || partner)) evidence *= 0.45;
    // A rate question is answered by a passage that states a rate. Footnotes and "w.e.f." lines
    // on a rates page match every word of the question and say nothing.
    if (wantsRate && !/\d\s?%/.test(c.text)) evidence *= 0.85;
    // Likewise a fee / rent / amount question needs a passage that states a sum of money.
    if (wantsAmount && !/(₹|\brs\.?|\binr)\s?\d|\b\d{1,3}(,\d{2,3})+\b|\b\d{3,}\b|\b(nil|zero|free|waived|lakhs?|crores?)\b/i.test(c.text)) evidence *= 0.85;
    // Bulk-deposit tables (₹3 crore and above) are not what a retail customer means by "FD rate".
    if (!wantsBulk && /bulk/.test(c.url)) evidence *= 0.9;
    // The page's own name. "savings account documents" is about the savings-account page, not
    // its digital / Vikaas / Kisan variants; "Zenith+ fee" is about the Zenith+ page, not another card's.
    const slug = ft.slug;
    let slugFit = 0;
    if (!wantsEmail && !wantsPhone && slug.length && slug.some((t) => analysis.terms.has(t))) {
      const extra = slug.filter((t) => !analysis.terms.has(t)).length;
      slugFit = extra === 0 ? 0.05 : -0.06 * Math.min(1, extra / slug.length);
    }
    // An FAQ that asks the customer's own question (same words, nothing extra) is the answer.
    let sameQuestion = 0;
    if (c.kind === 'faq' && core.length >= 3) {
      const fq = ft.faqQ;
      if (fq.size) { const inter = core.filter((t) => fq.has(t)).length; const j = inter / (fq.size + core.length - inter); if (j >= 0.75) sameQuestion = 0.08 * j; }
    }
    // "How do I ...?" is answered by the section that explains how, not the one that says whether.
    const howFit = wantsHow && /^(how\b|steps?\b|process\b|procedure\b)|\bhow to\b/i.test((c.heading || '').split(' > ').pop()) ? 0.04 : 0;
    const contactBoost = (wantsEmail || wantsPhone) && !partner && /^support/.test(c.category || '') ? 0.2 : 0;
    const score = Math.min(1, evidence) + contactBoost + 0.1 * headPrecision * Math.min(1, headCov * 2) + sourcePrior(c) + slugFit + sameQuestion + howFit + (c.kind === 'faq' ? 0.02 : 0) + (c.kind === 'table' ? 0.01 : 0) - (c.stale ? 0.03 : 0);
    return { chunk: c, score, evidence: Math.max(0, Math.min(1, evidence)), coverage: cov, proximity: prox, headCoverage: headCov, cos: f.cos, bm25: f.bm };
  }).sort((a, b) => b.score - a.score);

  // diversity: at most 3 chunks per page, drop near-identical text
  const perUrl = new Map(); const seenText = new Set(); const results = [];
  for (const r of cand) {
    const n = perUrl.get(r.chunk.url) || 0;
    const sig = r.chunk.text.slice(0, 160);
    if (n >= 3 || seenText.has(sig)) continue;
    perUrl.set(r.chunk.url, n + 1); seenText.add(sig);
    results.push(r);
    if (results.length >= topK) break;
  }
  return {
    results,
    evidence: results.length ? results[0].evidence : 0,
    analysis,
    dense: Boolean(qvec),
    timings: { retrieveMs: Math.round(performance.now() - t0) },
  };
}

/** Retrieve for several sub-queries and interleave, keeping each part represented. */
const ASPECT_NAMED = /^(rate|interest|fee|charg|cost|limit|balanc|document|eligib|tenur|emi|penalt|benefit|featur|reward)/;
export async function retrieveMulti(queries, opts = {}) {
  const runs = await Promise.all(queries.map(async (q) => {
    const main = await retrieve(q, { ...opts, analysis: undefined });
    // "Compare A and B" names two products and no attribute. What tells products apart is who
    // can have them and what they cost, so fetch those passages from each product's own page.
    if (!opts.aspect || !main.results.length || [...main.analysis.terms.keys()].some((t) => ASPECT_NAMED.test(t))) return main;
    const extra = await retrieve(`${q} ${opts.aspect}`, { ...opts, analysis: undefined });
    const page = main.results[0].chunk.url;
    const add = extra.results.filter((r) => r.chunk.url === page && r.chunk.id !== main.results[0].chunk.id).slice(0, 2);
    const ids = new Set(add.map((r) => r.chunk.id));
    return { ...main, results: [main.results[0], ...add, ...main.results.slice(1).filter((r) => !ids.has(r.chunk.id))] };
  }));
  const seen = new Set(); const results = [];
  const max = Math.max(...runs.map((r) => r.results.length));
  for (let k = 0; k < max && results.length < (opts.topK || config.retrieval.topK); k++) {
    runs.forEach((run, part) => {
      const r = run.results[k];
      if (r && !seen.has(r.chunk.id)) { seen.add(r.chunk.id); results.push({ ...r, part }); }
    });
  }
  return {
    results,
    // every part must be supported: the weakest part bounds the evidence
    evidence: Math.min(...runs.map((r) => r.evidence)),
    partEvidence: runs.map((r) => r.evidence),
    analysis: runs[0].analysis,
    analyses: runs.map((r) => r.analysis),
    dense: runs.some((r) => r.dense),
    timings: { retrieveMs: runs.reduce((a, r) => a + r.timings.retrieveMs, 0) },
  };
}
