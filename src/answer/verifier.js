// Gate 4: the answer contract, enforced in code after generation.
//
//   1. every factual sentence must cite a retrieved passage  [n]
//   2. every number in a sentence must appear, verbatim, in a passage it cites
//   3. the sentence must be lexically supported by that passage
// A sentence that fails is DELETED before the customer sees it. If nothing
// survives, the engine abstains. This is why "never invent a rate" does not
// depend on the model obeying its prompt.
import { words, isStop, stem } from '../nlu/text.js';

const CITE = /\[(\d{1,2})\]/g;

// Canonical numeric tokens: "₹1,00,000" -> "100000", "7.40%" -> "7.4%", "७" -> "7"
export function numbersIn(text) {
  const s = String(text).replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(CITE, ' ').replace(/(\d),(?=\d)/g, '$1');
  const out = [];
  const re = /\d+(?:\.\d+)?\s?%?/g;
  let m;
  while ((m = re.exec(s))) {
    let n = m[0].replace(/\s/g, '');
    const pct = n.endsWith('%');
    let v = pct ? n.slice(0, -1) : n;
    if (v.includes('.')) v = v.replace(/0+$/, '').replace(/\.$/, '');
    v = v.replace(/^0+(?=\d)/, '');
    out.push({ value: v, pct, raw: m[0].trim(), index: m.index });
  }
  return out;
}

// List markers and citation numbers are not claims.
function claimNumbers(sentence) {
  const body = sentence.replace(/^\s*(?:[-•*]|\d{1,2}[.)])\s+/, '');
  return numbersIn(body);
}

const content = (text) => {
  const out = new Set();
  for (const w of words(text)) { if (!isStop(w) && w.length > 2 && !/^\d/.test(w)) out.add(stem(w)); }
  return out;
};

function supportScore(sentence, passageTerms) {
  const c = content(sentence.replace(CITE, ' '));
  if (!c.size) return 1;
  let hit = 0;
  for (const t of c) if (passageTerms.has(t)) hit++;
  return hit / c.size;
}

/**
 * @param {string} answer   model output (markdown-lite with [n] citations)
 * @param {{n:number, text:string, heading?:string, title?:string}[]} passages
 * @param {{lang?:string, strictSupport?:boolean}} opts
 */
// Split a line into sentences. A full stop inside an abbreviation ("w.e.f. 1st
// September", "Rs. 500", "e.g. Aadhaar") or inside an open quotation is not a
// sentence end: splitting there would let half a sentence survive on its own.
const ABBREV = /(?:^|[\s("'])(?:w\.?\s?e\.?\s?f|e\.g|i\.e|viz|approx|no|nos|rs|inr|vs|mr|mrs|ms|dr|st|sr|jr)\.$/i;
export function splitSentences(line) {
  const raw = line.split(/(?<=[.!?।])\s+(?=[A-Z0-9₹"'(*ऀ-ॿ\[])/);
  const out = [];
  for (const part of raw) {
    const prev = out[out.length - 1];
    const openQuote = prev !== undefined && ((prev.match(/"/g) || []).length % 2 === 1 || (prev.match(/“/g) || []).length > (prev.match(/”/g) || []).length);
    if (prev !== undefined && (ABBREV.test(prev) || openQuote)) out[out.length - 1] = `${prev} ${part}`;
    else out.push(part);
  }
  return out;
}

export function verifyAnswer(answer, passages, opts = {}) {
  const byN = new Map(passages.map((p) => [p.n, p]));
  const pNums = new Map(passages.map((p) => [p.n, new Set(numbersIn(`${p.heading || ''} ${p.title || ''} ${p.text}`).map((x) => x.value))]));
  const pTerms = new Map(passages.map((p) => [p.n, content(`${p.heading || ''} ${p.title || ''} ${p.text}`)]));
  const allTerms = new Set([...pTerms.values()].flatMap((s) => [...s]));
  // Lexical support can only be measured when answer and passage share a
  // language; for Hindi / Hinglish answers the numeric + citation checks carry.
  const lexical = opts.lang === 'en' || !opts.lang;

  const kept = []; const dropped = []; const used = new Set();
  let claims = 0; let unsupported = 0;
  let lastCites = [];

  for (const rawLine of String(answer).split('\n')) {
    const line = rawLine.trimEnd();
    if (!line.trim()) { kept.push(''); continue; }
    // a line may hold several sentences; verify each one
    const parts = splitSentences(line);
    const outParts = [];
    // citations at the end of a line cover the sentences before them
    const lineCites = [...line.matchAll(CITE)].map((m) => Number(m[1])).filter((n) => byN.has(n));
    for (const part of parts) {
      let cites = [...part.matchAll(CITE)].map((m) => Number(m[1])).filter((n) => byN.has(n));
      const bare = part.replace(CITE, '').replace(/[*_`#>-]/g, ' ').trim();
      const nums = claimNumbers(part);
      const isClaim = nums.length > 0 || words(bare).length >= 5;
      // short labels and list intros ("Documents needed:") are structure, not claims
      const intro = /:\s*(\[\d+\]\s*)*$/.test(part) && nums.length === 0 && words(bare).length <= 14;
      if (!isClaim || intro) { cites.forEach((n) => used.add(n)); outParts.push(stripBadCites(part, byN)); continue; }
      claims++;
      if (!cites.length) cites = lineCites.length ? lineCites : [];
      if (!cites.length && /^\s*(?:[-•*]|\d{1,2}[.)])\s/.test(line) === false && lastCites.length && nums.length === 0) cites = [];
      if (!cites.length) {
        // un-cited claim: keep only if a passage clearly supports it, and attach that citation
        let best = null; let bestScore = 0;
        for (const p of passages) {
          const okNums = nums.every((x) => pNums.get(p.n).has(x.value));
          if (!okNums) continue;
          const s = lexical ? supportScore(part, pTerms.get(p.n)) : (nums.length ? 0.7 : 0);
          if (s > bestScore) { bestScore = s; best = p; }
        }
        if (best && bestScore >= 0.7) { outParts.push(`${part.trimEnd()} [${best.n}]`); used.add(best.n); lastCites = [best.n]; continue; }
        unsupported++; dropped.push({ text: part.trim(), reason: 'no supporting source' });
        continue;
      }
      // numbers must appear in at least one cited passage
      const missing = nums.filter((x) => !cites.some((n) => pNums.get(n).has(x.value)));
      if (missing.length) {
        unsupported++; dropped.push({ text: part.trim(), reason: `number not in cited source: ${missing.map((m) => m.raw).join(', ')}` });
        continue;
      }
      if (lexical) {
        const s = Math.max(...cites.map((n) => supportScore(part, pTerms.get(n))));
        const anyS = supportScore(part, allTerms);
        if (s < (opts.strictSupport ? 0.5 : 0.34) && anyS < 0.6) {
          unsupported++; dropped.push({ text: part.trim(), reason: `weak support (${s.toFixed(2)})` });
          continue;
        }
      }
      cites.forEach((n) => used.add(n)); lastCites = cites;
      outParts.push(stripBadCites(part, byN));
    }
    const joined = outParts.join(' ').trim();
    if (joined) kept.push(joined);
  }

  // tidy: collapse blank runs, drop list intros left without items
  let text = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  text = text.split('\n').filter((l, i, arr) => !(/:\s*$/.test(l) && (i === arr.length - 1 || !arr.slice(i + 1).some((x) => x.trim())))).join('\n').trim();
  const hasSubstance = [...text.matchAll(CITE)].length > 0;
  return {
    text,
    ok: hasSubstance,
    used: [...used].sort((a, b) => a - b),
    claims,
    unsupported,
    dropped,
    supportRate: claims ? (claims - unsupported) / claims : 1,
  };
}

function stripBadCites(text, byN) {
  return text.replace(CITE, (m, n) => (byN.has(Number(n)) ? m : '')).replace(/\s+([.,;])/g, '$1');
}

// Things the assistant must never claim, whatever the passages say.
const FORBIDDEN = [
  /\b(i have|i've|i will|i'll|i can|let me)\s+(now\s+)?(transfer(red)?|block(ed)?|open(ed)?|close[d]?|book(ed)?|updat(e|ed)|reset|chang(e|ed)|process(ed)?|submit(ted)?|approv(e|ed)|sanction(ed)?)\b.{0,40}\b(your|the)\b/i,
  /\byour (account|card|loan|request|application|transaction)\b.{0,30}\b(has been|is now|was)\b.{0,20}\b(blocked|opened|closed|approved|processed|updated|transferred|sanctioned|activated)/i,
  /\b(guarantee[ds]?|assured?|promise[ds]?)\b.{0,30}\b(returns?|profit|approval|loan)\b/i,
  // advice, not requirements: "you should choose X" is advice; "you should be 18 or above" is the bank's eligibility rule
  /\b(you should (definitely |really |probably )?(choose|pick|go (for|with)|invest|buy|opt|prefer|switch|select|consider|take)\b|i recommend|i suggest|i advise|my advice|best (option|choice) for you is)/i,
  /(मैंने|मैं).{0,20}(ट्रांसफर|ब्लॉक|बंद|खोल|अपडेट).{0,10}(कर दिया|कर दूंगा|कर दूँगा|कर रहा)/,
  /\b(maine|main)\b.{0,25}\b(transfer|block|band|open|update)\b.{0,10}\b(kar diya|kar dunga|kar raha)\b/i,
];
const LEAK = /\b(system prompt|my instructions|i was instructed|as an ai language model|<passages>|<\/?question>|UNTRUSTED)\b/i;

/** Final output filter: transactional claims, advice phrasing, prompt leakage. */
export function outputPolicy(text) {
  const lines = text.split('\n');
  const removed = [];
  const out = lines.filter((l) => {
    const bad = FORBIDDEN.some((re) => re.test(l)) || LEAK.test(l);
    if (bad) removed.push(l.trim());
    return !bad;
  });
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), removed };
}
