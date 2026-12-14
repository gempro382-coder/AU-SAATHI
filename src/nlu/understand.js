// Query understanding: language detection, Hindi/Hinglish -> search terms,
// typo repair against the corpus vocabulary, follow-up contextualisation and
// decomposition of comparison questions.
import { words, stem, isStop, levenshtein, terms } from './text.js';
import { HINGLISH, HINGLISH_FUNCTION, HINDI, EXPAND, PHRASES, NO_FIX } from './lexicon.js';

const DEVANAGARI = /[ऀ-ॿ]/;
const ALWAYS = new Set(['fd', 'rd', 'roi', 'kyc', 'amb', 'mab', 'emi', 'atm', 'pos', 'tds', 'ifsc', 'nach', 'cc', 'dc', 'neft', 'upi']);

/** @returns {'en'|'hi'|'hinglish'} */
export function detectLanguage(text) {
  const s = String(text || '');
  const letters = s.replace(/[^\p{L}]/gu, '');
  if (!letters) return 'en';
  const dev = (s.match(/[ऀ-ॿ]/g) || []).length;
  if (dev / letters.length > 0.3) return 'hi';
  const w = words(s);
  if (!w.length) return 'en';
  // Only unambiguous signals count: "the", "is", "to", "me" are Hindi function
  // words in Roman script but far more often plain English.
  let fn = 0; let lex = 0;
  for (const t of w) {
    if (HINGLISH_FUNCTION.has(t) && !AMBIGUOUS_FN.has(t)) fn++;
    else if (HINGLISH[t] !== undefined && !ALWAYS.has(t) && !ENGLISH_COLLISION.has(t) && HINGLISH[t].split(' ')[0] !== t) lex++;
  }
  // function words are strong evidence; lexicon nouns ("kisan", "bachat") are weaker
  if (fn >= 2 || lex >= 2 || (fn >= 1 && (lex >= 1 || w.length <= 5))) return 'hinglish';
  return 'en';
}

const AMBIGUOUS_FN = new Set('the is in us to do me hi main so he ho an tab de na par pe un sir madam please or h mat tak no bhai ya ab se hum on kar ko koi'.split(' '));
const HINDI_STOP = new Set(`एयू बैंक एयूबैंक के की का को से में पर है हैं था थी थे और या लेकिन तो भी ही नहीं मत क्या क्यों कैसे कैसा कैसी कब कहाँ कहां कौन कौनसा कौनसी कितना कितनी कितने
मुझे मुझको मेरा मेरी मेरे मैं हम हमें हमारा आप आपका आपकी आपके यह वह ये वो इस उस इन उन इसका उसका लिए चाहिए करना करने करें करे कर करूं करूँ किया सकता सकती सकते
हूँ हूं हो होता होती होते होगा होगी बताओ बताइए बताएं बताइये बता कृपया जी हाँ हां कुछ सब सभी कोई अभी अब एक वाला वाली वाले रहा रही रहे गया गई गए दें दो देना दीजिए लेना
साथ बारे जब तब अगर यदि फिर बहुत ज़रा जानकारी जानना चाहता चाहती चाहते मिल मिलता मिलती मिलेगा मिलेगी लगता लगती लगेगा कि जो तक द्वारा`.split(/\s+/));

// Lexicon keys that are also ordinary English words: only translated when the
// sentence is already known to be Hinglish.
const ENGLISH_COLLISION = new Set(['band', 'had', 'din', 'par', 'dar', 'kam', 'pata', 'sa', 'ca', 'ac', 'kho', 'gum', 'do', 'to', 'the', 'me', 'is', 'in', 'us', 'main', 'he', 'so', 'rate', 'fees', 'charge', 'mobile', 'app', 'saving', 'aap', 'lena', 'sona', 'jama']);

// Loose Devanagari -> Latin transliteration, used only to fuzzy-match English
// words written in Devanagari against the corpus vocabulary.
const DEV_MAP = { अ: 'a', आ: 'a', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o', ऍ: 'e', क: 'k', ख: 'kh', ग: 'g', घ: 'gh', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n', प: 'p', फ: 'f', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh', ष: 'sh', स: 's', ह: 'h', 'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ं': 'n', 'ँ': 'n', '्': '', '़': '', 'ः': '', 'ृ': 'ri' };
function translit(w) {
  let out = '';
  const ch = [...w];
  ch.forEach((c, i) => {
    const m = DEV_MAP[c];
    if (m === undefined) return;
    out += m;
    // inherent 'a' after a consonant that is not followed by a vowel sign / virama / end
    const isCons = /[क-ह]/.test(c);
    const next = ch[i + 1];
    if (isCons && next && /[क-ह]/.test(next) && i < ch.length - 2) out += 'a';
  });
  return out;
}

const isSubseq = (a, b) => { let i = 0; for (const ch of b) if (ch === a[i]) i++; return i === a.length; };
function closestVocab(token, vocab, maxDist) {
  // two neighbouring letters typed in the wrong order ("crad" -> "card") is one slip, not two
  let swap = null;
  for (let i = 0; i < token.length - 1; i++) {
    if (token[i] === token[i + 1]) continue;
    const t = token.slice(0, i) + token[i + 1] + token[i] + token.slice(i + 2);
    const df = vocab.get(t);
    if (df >= 3 && (!swap || df > swap.df)) swap = { term: t, d: 1, df };
  }
  if (swap) return swap;
  let best = null; let bestScore = 0;
  const first = token[0];
  for (const [term, df] of vocab) {
    if (term.length < 3 || Math.abs(term.length - token.length) > maxDist || /\d/.test(term)) continue;
    if (term[0] !== first && term[1] !== token[1]) continue; // typos rarely change both leading letters
    const d = levenshtein(token, term, maxDist);
    if (d > maxDist) continue;
    // a dropped or doubled letter ("fixd", "acount") is the commonest typo: prefer it over a substitution ("find")
    const dropped = isSubseq(term, token) || isSubseq(token, term);
    if (term.length < 4 && !dropped) continue;
    const score = Math.log(1 + df) / (1 + d * 2) + (term[0] === first ? 0.5 : 0) + (dropped ? 2 : 0);
    if (score > bestScore) { bestScore = score; best = { term, d, df }; }
  }
  return best;
}

/**
 * Turn a (standalone) question into weighted search terms.
 * @returns {{lang, terms:Map<string,number>, core:string[], corrections:object[], english:string}}
 */
const IDIOMS = [
  // "kitne se kitne tak": from how much to how much -> a range of amounts
  [/\bkitn[aie] se kitn[aie]\b|\bkahan se kahan tak\b|कितने से कितने|कहाँ से कहाँ तक/i, 'range amount'],
  // "tenure kitna hota hai", "अवधि कितनी होती है": how long can the term be -> the range of tenures
  [/\b(tenure|avadhi|avdhi)\s+kitn[aie]\b|अवधि\s+कितन/i, 'range'],
  // "kitna time lagta hai": how long does it take
  [/\bkitn[aie] (time|samay|der|din) (lagt|lage)|कितना (समय|टाइम) लग/i, 'how long take duration'],
  // "kab milta hai", "kitne time me milta hai": when is it paid / credited
  [/\bkab (milt|mileg|aat|credit|jama)|\bkitne (time|din|samay) (me|mein) (milt|aat)|कब (मिलत|जमा|आत)/i, 'credited payout'],
];
export function analyseQuery(text, index, langHint) {
  const lang = langHint && langHint !== 'auto' ? langHint : detectLanguage(text);
  // Idioms that are only grammar word by word but carry the question as a whole.
  for (const [re, gloss] of IDIOMS) if (re.test(text)) text = `${text} ${gloss}`;
  const hinglish = lang === 'hinglish';
  const out = new Map();        // term -> weight
  const core = [];              // the customer's own content terms (for coverage)
  const corrections = [];
  const english = [];
  const syn = new Map();        // core term -> accepted synonyms (for evidence coverage)
  const unknown = [];           // content words the corpus has never seen (count against coverage)
  const add = (t, w, isCore) => {
    t = stem(t);
    if (!t || isStop(t)) return;
    out.set(t, Math.max(out.get(t) || 0, w));
    if (isCore && !core.includes(t)) core.push(t);
  };

  const addMapped = (mapped, w) => {
    const toks = mapped.split(' ').filter(Boolean);
    if (toks.length < 2 || PHRASES.has(mapped)) { for (const t of toks) { add(t, w, true); english.push(t); } return; }
    const head = stem(toks[0]);
    add(toks[0], w, true); english.push(toks[0]);
    for (const alt of toks.slice(1)) { const s = stem(alt); if (!isStop(s) && !out.has(s)) out.set(s, 0.5); (syn.get(head) || syn.set(head, []).get(head)).push(s); }
  };
  for (const raw of words(text)) {
    const w = raw.replace(/'s$|'/g, '');
    if (!w) continue;
    if (DEVANAGARI.test(w)) {
      if (HINDI_STOP.has(w)) continue;
      const mapped = HINDI[w] ?? HINDI[w.replace(/[ोेंाीूु़]+$/u, '')];
      if (mapped !== undefined) { addMapped(mapped, 1); continue; }
      // maybe an English word in Devanagari script (e.g. रिवार्ड्स)
      const lat = translit(w);
      if (lat.length >= 5 && index?.vocab) {
        const hit = index.vocab.has(stem(lat)) ? { term: stem(lat) } : closestVocab(stem(lat), index.vocab, lat.length >= 8 ? 2 : 1);
        if (hit) { add(hit.term, 0.8, true); english.push(hit.term); continue; }
      }
      // keep the word: Hindi pages are indexed in Devanagari too. It only counts
      // towards evidence coverage if the corpus actually contains it.
      add(w, 0.6, Boolean(index?.vocab?.has(w)));
      if (index?.vocab && !index.vocab.has(w) && w.length >= 3) unknown.push(w);
      continue;
    }
    if (hinglish && HINGLISH_FUNCTION.has(w)) continue;
    const lex = HINGLISH[w];
    if (lex !== undefined && (ALWAYS.has(w) || (hinglish && (!ENGLISH_COLLISION.has(w) || !index?.vocab?.has(stem(w)))) || (hinglish && ENGLISH_COLLISION.has(w) && lex.split(' ')[0] === w))) {
      addMapped(lex, 1);
      continue;
    }
    if (isStop(w)) continue;
    const st = stem(w);
    if (/\d/.test(w) || !index?.vocab || index.vocab.has(st)) {
      add(w, 1, true); english.push(w);
    } else if (w.length >= 4) {
      // unknown word: try the Hinglish lexicon with a typo, then the corpus vocabulary
      const lexHit = hinglish ? Object.keys(HINGLISH).find((k) => k.length >= 4 && levenshtein(k, w, 1) <= 1) : null;
      if (lexHit && HINGLISH[lexHit]) { addMapped(HINGLISH[lexHit], 0.9); corrections.push({ from: w, to: HINGLISH[lexHit] }); continue; }
      const hit = NO_FIX.has(w) ? null : closestVocab(st, index.vocab, w.length >= 7 ? 2 : 1);
      if (hit && !isStop(hit.term)) { add(hit.term, 0.85, true); english.push(hit.term); corrections.push({ from: w, to: hit.term }); } else { add(w, 0.6, true); english.push(w); }
    } else if (/^[a-z]{1,3}$/.test(w)) { out.set(st, 0.3); english.push(w); /* short unknown token: too little signal to demand */ } else { add(w, 0.6, true); english.push(w); }
    for (const e of EXPAND[w] || EXPAND[st] || []) { if (!out.has(stem(e))) out.set(stem(e), 0.35); (syn.get(st) || syn.set(st, []).get(st)).push(stem(e)); }
  }
  // expansions for translated terms as well
  for (const t of [...core]) for (const e of EXPAND[t] || []) { if (!out.has(stem(e))) out.set(stem(e), 0.35); (syn.get(t) || syn.set(t, []).get(t)).push(stem(e)); }
  return { lang, terms: out, core, syn, unknown, corrections, english: english.join(' ') };
}

// ---------------------------------------------------------------------------
// Follow-ups
// ---------------------------------------------------------------------------
const FOLLOW_START = /^(and|also|what about|how about|or|but|then|so|ok|okay|aur|or|phir|fir|toh|to|accha|achha|iske|iska|iski|uske|uska|uski|isme|usme|और|फिर|तो|इसके|इसका|इसकी|उसके|उसका|इसमें|अच्छा)\b/i;
const PRONOUN = /\b(it|its|this|that|these|those|they|them|their|the same|same one|above|former|latter|one|ones|iske|iska|iski|isme|isko|uske|uska|uski|usme|usko|ye|yeh|wo|woh|wahi|vahi)\b|इसके|इसका|इसकी|इसमें|इसको|उसके|उसका|उसकी|यह|वह|वही/i;

/**
 * Rewrite a follow-up into a standalone search query using the previous turn.
 * Deterministic fallback for when no LLM rewrite is available.
 */
export function contextualise(question, history, index) {
  const prev = [...(history || [])].reverse().find((h) => h.topic);
  if (!prev) return { query: question, usedContext: false, mode: 'none' };
  const q = question.trim();
  const a = analyseQuery(q, index);
  const hasEntity = a.core.some((t) => ENTITY.test(t));
  const short = words(q).length <= 7;
  // explicit: the wording itself points backwards ("and its charges?", "iska rate?")
  // maybe:    short and names no product - could be a follow-up or a fresh question;
  //           the engine decides by comparing the evidence each reading finds.
  const explicit = FOLLOW_START.test(q) || PRONOUN.test(q);
  // "kitna hai?" / "how much?" with neither a product nor an attribute cannot stand alone:
  // it asks for the figure the conversation was already about.
  const hasAttr = a.core.some((t) => ATTRIBUTE.test(t));
  const bareHowMuch = short && !hasEntity && !hasAttr && /\b(kitn[aie]|how much|how many)\b|कितन[ाीे]/i.test(q);
  const mode = (explicit || bareHowMuch) && !hasEntity ? 'explicit' : (explicit || (short && !hasEntity)) ? 'maybe' : 'none';
  if (mode === 'none') return { query: q, usedContext: false, mode };
  // "FD ka interest rate?" then "senior citizen ke liye kitna hai?": the follow-up names no
  // attribute of its own, so it is still asking about the previous one (the rate).
  let attr = '';
  if (!hasAttr && prev.q) {
    const pa = analyseQuery(prev.q, index);
    attr = [...new Set(pa.english.split(' ').filter((w) => w && ATTRIBUTE.test(stem(w))))].slice(0, 3).join(' ');
  }
  return { query: `${q} ${attr} ${prev.topic}`.replace(/\s+/g, ' ').trim(), standalone: q, usedContext: true, mode };
}

// Words that name what is being asked about a product.
const ATTRIBUTE = /^(rate|interest|fee|charg|cost|limit|balanc|document|eligib|tenur|emi|penalt|benefit|featur|reward|timing|minimum|maximum)/;

// Words that name a banking product / subject.
const ENTITY = /^(account|saving|sav|current|salary|deposit|fd|rd|fixed|recurring|loan|card|credit|debit|locker|insurance|fastag|upi|netbanking|app|forex|nri|mutual|fund|demat|cheque|atm|branch|kyc|aadhaar|pan|royale|ivy|eternity|platinum|zenith|altura|vetta|lit|kosmo|home|gold|vehicle|car|personal|business|kisan|agri|tractor)$/;

/** Topic to carry into the next turn: the product / subject terms of this one. */
export function topicOf(analysis, citedTitles = []) {
  // carry the SUBJECT (product), not the previous question's attribute
  // (un-stemmed words: the topic is re-analysed as part of the next question)
  const ents = [...new Set(analysis.english.split(' ').filter((w) => w && ENTITY.test(stem(w))))];
  if (ents.length) return ents.slice(0, 4).join(' ');
  const title = citedTitles[0] ? citedTitles[0].toLowerCase() : '';
  const fromTitle = words(title).filter((w) => !isStop(w)).slice(0, 4);
  return (fromTitle.length ? fromTitle : analysis.core.slice(0, 3)).join(' ');
}

// ---------------------------------------------------------------------------
// Decomposition: "compare A and B", "A vs B", "difference between A and B"
// ---------------------------------------------------------------------------
export function decompose(query) {
  const q = query.replace(/[?.!]+$/g, '').trim();
  let m = q.match(/^(?:please\s+)?(?:compare|comparison (?:of|between)|difference(?:s)? between|diff between)\s+(.+?)\s+(?:and|with|vs\.?|versus|or|aur|और)\s+(.+)$/i)
    || q.match(/^(.+?)\s+(?:vs\.?|versus|v\/s|banam|बनाम)\s+(.+)$/i)
    || q.match(/^(.+?)\s+(?:aur|और|and)\s+(.+?)\s+(?:me|mein|में|ka|ke|ki|का|के)?\s*(?:antar|fark|farak|difference|tulna|compare|अंतर|फर्क|तुलना).*$/i)
    || q.match(/^(?:which is better|kaun ?sa (?:better|behtar|accha) hai)[,:]?\s+(.+?)\s+(?:or|ya|या)\s+(.+)$/i);
  if (!m) {
    const two = q.match(/^(.+?)\s+(?:and also|and|aur|और|&)\s+(.+)$/i);
    if (two) {
      const strip = (s) => s.replace(/^(?:please\s+)?(?:tell me|what is|what's|what are|batao|bataiye)\s+/i, '').replace(/\b(dono|both)?\s*(batao|bataiye|bata do|बताइए|बताओ)\s*$/i, '').trim();
      const p1 = strip(two[1]); const p2 = strip(two[2]);
      const content = (s) => terms(s, { dropStop: true }).length;
      // both halves must be questions in their own right ("fees and charges" is not)
      if (content(p1) >= 3 && content(p2) >= 3 && p1.length <= 90 && p2.length <= 90) return { parts: [p1, p2], comparison: false };
    }
    return null;
  }
  const a = m[1].trim(); let b = m[2].trim();
  if (a.length < 2 || b.length < 2 || a.length > 80 || b.length > 80) return null;
  // "royale and platinum savings account" -> share the trailing noun phrase
  const tail = b.match(/\b((?:savings?|current|salary)\s+accounts?|credit cards?|debit cards?|accounts?|cards?|loans?|deposits?|fd|rd)\b.*$/i);
  const aFull = tail && !/\b(account|card|loan|deposit|fd|rd)s?\b/i.test(a) ? `${a} ${tail[0]}` : a;
  b = b.replace(/\b(for me|please|batao|bataiye)\b/gi, '').trim();
  // "FD rates for regular customers and senior citizens": the second half is about the same thing
  const cut = aFull.toLowerCase().lastIndexOf(' for ');
  if (cut > 0 && !/\bfor\b/i.test(b) && words(b).length <= 3) b = `${aFull.slice(0, cut + 5)}${b}`;
  return { parts: [aFull, b], comparison: true };
}
