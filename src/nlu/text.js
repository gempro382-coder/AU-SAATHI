// Tokenisation shared by the indexer and the query pipeline.

const STOP = new Set(`a an the is are was were be been being am do does did has have had of in on at to for from by with about as into than then that this these those it its
i me my we our you your he she they them their what which who whom whose when where why how can could would should shall will may might must
and or but if so not no yes also just only very more most some any all each please tell know want need get give show there here kindly
id via through often out per upon
au bank small finance sfb`.split(/\s+/));

// Words that carry the question's intent even though they are frequent.
const KEEP = new Set(['how', 'not', 'no', 'more', 'most', 'all']);

export function isStop(t) { return STOP.has(t) && !KEEP.has(t); }

// Light, conservative stemmer: enough to match plural / tense variants
// without the over-stemming that hurts product names.
export function stem(t) {
  if (t.length <= 3 || /\d/.test(t) || /[ऀ-ॿ]/.test(t)) return t;
  if (t.endsWith('ies') && t.length > 4) return t.slice(0, -3) + 'y';
  if (t.endsWith('sses')) return t.slice(0, -2);
  if (t.endsWith('ing') && t.length > 6) return t.slice(0, -3);
  if (t.endsWith('ed') && t.length > 4 && !t.endsWith('eed')) return t.slice(0, -2);
  if (t.endsWith('es') && t.length > 4 && /(ch|sh|x|z|ss)es$/.test(t)) return t.slice(0, -2);
  if (t.endsWith('s') && !t.endsWith('ss') && !t.endsWith('us') && !t.endsWith('is')) return t.slice(0, -1);
  return t;
}

export function normaliseText(s) {
  return String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[‘’‛`´]/g, "'").replace(/[“”]/g, '"')
    .replace(/₹\s*/g, ' rs ').replace(/&/g, ' and ')
    .replace(/(\d),(?=\d)/g, '$1'); // 1,00,000 -> 100000
}

/** Raw word tokens (no stemming, no stop-word removal). */
export function words(s) {
  // "Zenith+" / "Zenith⁺" is a different product from "Zenith": keep the plus as a word
  s = String(s ?? '').replace(/([A-Za-z])\s?[+⁺](?![A-Za-z0-9+])/g, '$1 plus ');
  return normaliseText(s).match(/[a-z]+(?:'[a-z]+)?|\d+(?:\.\d+)?%?|[ऀ-ॿ]+/g) || [];
}

/** Index / query terms: stemmed, with possessives removed. */
export function terms(s, { dropStop = false } = {}) {
  const out = [];
  for (let w of words(s)) {
    w = w.replace(/'s$|'$/g, '').replace(/'/g, '');
    if (!w) continue;
    if (dropStop && isStop(w)) continue;
    out.push(stem(w));
  }
  return out;
}

export function levenshtein(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // transposition (Damerau)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (prev._pp?.[j - 2] ?? 99) + 1);
      cur[j] = v; if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    cur._pp = prev; prev = cur;
  }
  return prev[b.length];
}

export const sentences = (text) => String(text).split(/\n+|(?<=[.!?।])\s+(?=[A-Z0-9₹"'(ऀ-ॿ])/).map((s) => s.trim()).filter(Boolean);
