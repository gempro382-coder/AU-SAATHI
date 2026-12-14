// Structure-aware chunking.
//   - a FAQ pair is one retrievable unit (question + answer)
//   - a table stays a table: each chunk repeats the header row, each row is a fact
//   - prose is packed per heading section, never across sections
import { blockKey, blockText, sha } from './extract.js';

const MAX = 1100;   // target upper bound for a chunk, in characters
const MIN = 60;     // anything shorter is merged or dropped

// Calls to action carry no information.
const CTA_WORDS = '(learn more|know more|read more|view more|see more|see all( accounts)?|view all|apply now|apply online|open account|open now|click here|try now|proceed|explore( now)?|get started|download( the app| now)?|search|submit|next|previous|back|close|cancel|yes|no|ok|\\*?t&c apply|view details|check now|calculate|get support|locate us|book now|invest now|buy now|login|register|share|copy|menu|watch the experience|watch now|get in touch|enquire now|talk to us|request a call ?back)';
const CTA = new RegExp(`^(${CTA_WORDS}[\\s.|,>›→]*)+$`, 'i');

function splitLong(text, max = MAX) {
  if (text.length <= max) return [text];
  const parts = text.split(/(?<=[.!?।])\s+(?=[A-Z0-9₹"'(ऀ-ॿ])|\n/);
  const out = []; let buf = '';
  for (const p of parts) {
    if (buf && buf.length + p.length + 1 > max) { out.push(buf); buf = ''; }
    if (p.length > max) { for (let i = 0; i < p.length; i += max) out.push(p.slice(i, i + max)); continue; }
    buf = buf ? buf + ' ' + p : p;
  }
  if (buf) out.push(buf);
  return out;
}

function renderBlock(b) {
  if (b.t === 'p') return b.text;
  if (b.t === 'h') return b.text;
  if (b.t === 'list') return (b.title ? b.title + ':\n' : '') + b.items.map((i) => '- ' + i).join('\n');
  if (b.t === 'table') return renderTable(b.rows).join('\n');
  return blockText(b);
}

// Rows become "Header: value | Header: value" so a row is meaningful alone.
function renderTable(rows) {
  if (!rows.length) return [];
  const width = Math.max(...rows.map((r) => r.length));
  const header = rows[0];
  const headerLooksLikeHeader = rows.length > 1 && header.filter(Boolean).length >= Math.min(2, width)
    && header.every((c) => c.length < 80) && !header.some((c) => /^[₹\d.,% ]+$/.test(c) && c.trim() !== '');
  if (!headerLooksLikeHeader || width < 2) return rows.map((r) => r.filter(Boolean).join(' | '));
  return rows.slice(1).map((r) => r.map((c, i) => {
    if (!c) return '';
    const h = header[i] || '';
    return i === 0 || !h ? c : `${h}: ${c}`;
  }).filter(Boolean).join(' | '));
}

/**
 * @param {object[]} blocks  extracted blocks of one page
 * @param {Set<string>} boilerplate  block keys repeated across the site
 * @returns {{kind:string, heading:string, text:string, text_hash:string}[]}
 */
export function chunkPage(blocks, boilerplate = new Set()) {
  const chunks = [];
  const stack = []; // heading path
  let buf = []; let bufLen = 0; let bufKind = 'text';
  let pendingHeading = null; // heading that has no body yet
  let orphans = [];

  const path = () => stack.map((h) => h.text).slice(-3).join(' > ');
  const emit = (kind, heading, text) => {
    const t = text.trim();
    if (t.length < MIN && kind !== 'faq' && kind !== 'table') return;
    chunks.push({ kind, heading, text: t, text_hash: sha((heading || '') + '\n' + t).slice(0, 32) });
  };
  const flush = () => {
    if (buf.length) emit(bufKind, path(), buf.join('\n'));
    buf = []; bufLen = 0; bufKind = 'text';
  };
  const flushOrphans = (heading) => {
    if (orphans.length >= 2) emit('list', heading, orphans.map((o) => '- ' + o).join('\n'));
    orphans = [];
  };
  const add = (text, kind = 'text') => {
    pendingHeading = null;
    for (const piece of splitLong(text)) {
      if (bufLen && bufLen + piece.length > MAX) flush();
      buf.push(piece); bufLen += piece.length + 1;
      if (kind !== 'text') bufKind = kind;
    }
  };

  for (const b of blocks) {
    if (boilerplate.has(blockKey(b))) continue;
    if (b.t === 'h') {
      flush();
      // A heading immediately followed by another heading has no body: keep it
      // as a line item under its parent ("Assured benefits: - Video banking ...").
      if (pendingHeading && pendingHeading.level >= b.level) {
        orphans.push(pendingHeading.text);
        stack.pop();
      }
      while (stack.length && stack[stack.length - 1].level >= b.level) stack.pop();
      if (orphans.length && (!pendingHeading || b.level < pendingHeading.level)) flushOrphans(path());
      stack.push({ level: b.level, text: b.text });
      pendingHeading = b;
      continue;
    }
    if (b.t === 'p') {
      if (CTA.test(b.text) || b.text.length < 3) continue;
      add(b.text);
      continue;
    }
    if (b.t === 'list') {
      const items = b.items.filter((i) => !CTA.test(i));
      if (!items.length) continue;
      add(renderBlock({ ...b, items }), 'list');
      continue;
    }
    if (b.t === 'table') {
      flush(); pendingHeading = null;
      const lines = renderTable(b.rows);
      let part = []; let len = 0;
      for (const line of lines) {
        if (len && len + line.length > MAX) { emit('table', path(), part.join('\n')); part = []; len = 0; }
        part.push(line.slice(0, MAX)); len += line.length + 1;
      }
      if (part.length) emit('table', path(), part.join('\n'));
      continue;
    }
    if (b.t === 'faq') {
      flush(); pendingHeading = null;
      const answer = (b.parts || []).map(renderBlock).filter((t) => t && !CTA.test(t)).join('\n');
      if (!answer) continue;
      const pieces = splitLong(answer, MAX);
      const heading = [path(), b.q].filter(Boolean).join(' > ');
      pieces.forEach((p) => emit('faq', heading, `Q: ${b.q}\nA: ${p}`));
      continue;
    }
  }
  flush();
  if (pendingHeading) { orphans.push(pendingHeading.text); stack.pop(); }
  flushOrphans(path());

  // de-duplicate identical chunks inside one page
  const seen = new Set();
  return chunks.filter((c) => (seen.has(c.text_hash) ? false : seen.add(c.text_hash)));
}

// Blocks that appear on a large share of pages are site chrome (footer links,
// app-download banners, cross-sell carousels), not page content.
export function learnBoilerplate(pagesBlocks, { minShare = 0.08, minPages = 12 } = {}) {
  const df = new Map();
  for (const blocks of pagesBlocks) {
    const keys = new Set(blocks.map(blockKey));
    for (const k of keys) df.set(k, (df.get(k) || 0) + 1);
  }
  const threshold = Math.max(minPages, Math.floor(pagesBlocks.length * minShare));
  const out = new Set();
  for (const [k, n] of df) if (n >= threshold) out.add(k);
  return out;
}
