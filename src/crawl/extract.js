// HTML -> ordered content blocks.
//
// The page is reduced to a flat list of blocks that keep their structure:
//   { t:'h', level, text }            heading
//   { t:'p', text }                   paragraph
//   { t:'list', items:[...] }         bullet / numbered list
//   { t:'table', rows:[[...], ...] }  table, cell by cell (a fee table stays a table)
//   { t:'faq', q, a }                 question / answer pair
// Site chrome (header, mega menu, footer, pop-ups, forms) is removed
// structurally here; whatever chrome survives is removed statistically at
// index-build time (blocks repeated across a large share of pages).
import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';

const DROP_TAGS = 'script,style,noscript,svg,iframe,template,form,button,select,input,textarea,nav,header,footer,video,audio,canvas,picture,source,link,meta';
// A class token marks site chrome when it STARTS with one of these words
// ("header-container", "mega__col") - never when the word is only a BEM
// element suffix ("app-card__header" is real content).
const CHROME_TOKEN = /^(header|footer|au-footer|navigation|navbar|nav|mega|megamenu|breadcrumb|mobile-breadcrumb|top-bar|topbar|login|cookie|language|langauge|search-box|searchbox|sidebar|social|share|toast|loader|skip|accessibility|appstore|playstore|customer-care|chatbot|drawer-overlay|roles-wrapper|brand-wrapper|logo-wrapper)(?![a-z])/i;
const isChrome = (cls) => cls.split(/\s+/).some((t) => CHROME_TOKEN.test(t));
const BLOCK_TAGS = new Set(['p', 'div', 'section', 'article', 'li', 'ul', 'ol', 'table', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br', 'dl', 'dt', 'dd', 'blockquote', 'figure', 'figcaption', 'main', 'aside', 'details', 'summary', 'hr', 'address', 'pre']);

export const sha = (s) => createHash('sha256').update(s).digest('hex');

export function cleanText(s) {
  return String(s || '')
    .replace(/[​-‏‪-‮﻿]/g, '')
    .replace(/ /g, ' ')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

function metaContent($, sel) {
  const v = $(sel).first().attr('content');
  return v ? cleanText(v) : '';
}

// FAQ pairs published as schema.org JSON-LD are the most reliable source.
function jsonLdFaqs($) {
  const out = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    let data;
    try { data = JSON.parse($(el).contents().text()); } catch { return; }
    const visit = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(visit);
      const type = [].concat(node['@type'] || []);
      if (type.includes('Question') && node.name) {
        const ans = node.acceptedAnswer && (node.acceptedAnswer.text || (Array.isArray(node.acceptedAnswer) && node.acceptedAnswer[0]?.text));
        if (ans) {
          const a = cleanText(cheerio.load(`<div>${ans}</div>`)('div').text());
          const q = cleanText(cheerio.load(`<div>${node.name}</div>`)('div').text());
          if (q && a) out.push({ t: 'faq', q, a });
        }
      }
      for (const k of Object.keys(node)) if (typeof node[k] === 'object') visit(node[k]);
    };
    visit(data);
  });
  return out;
}

// Inline text of a node, with block-level children separated by newlines.
function textOf($, el) {
  let out = '';
  const walk = (node) => {
    if (node.type === 'text') { out += node.data; return; }
    if (node.type !== 'tag') return;
    const tag = node.name;
    if (tag === 'br') { out += '\n'; return; }
    if (tag === 'img') return;
    const block = BLOCK_TAGS.has(tag);
    if (block) out += '\n';
    for (const c of node.children || []) walk(c);
    if (block) out += '\n';
  };
  walk(el);
  return cleanText(out);
}

function tableRows($, table) {
  const rows = [];
  $(table).find('tr').each((_, tr) => {
    if ($(tr).closest('table')[0] !== table) return; // ignore nested tables
    const cells = [];
    $(tr).children('th,td').each((__, td) => {
      const text = textOf($, td).replace(/\n+/g, ' / ');
      const span = Math.min(parseInt($(td).attr('colspan') || '1', 10) || 1, 12);
      cells.push(text);
      for (let i = 1; i < span; i++) cells.push('');
    });
    if (cells.some((c) => c)) rows.push(cells);
  });
  return rows;
}

/**
 * @param {string} html
 * @param {string} url
 * @returns {{title:string, description:string, canonical:string|null, lang:string, robots:string, blocks:object[], text:string, contentHash:string}}
 */
export function extractPage(html, url) {
  const $ = cheerio.load(html, { scriptingEnabled: false });

  const title = cleanText($('meta[property="og:title"]').attr('content') || $('title').first().text() || $('h1').first().text());
  const description = metaContent($, 'meta[name="description"]');
  const robots = (metaContent($, 'meta[name="robots"]') || '').toLowerCase();
  let canonical = $('link[rel="canonical"]').attr('href') || null;
  try { canonical = canonical ? new URL(canonical, url).href : null; } catch { canonical = null; }
  const lang = ($('html').attr('lang') || 'en').slice(0, 2).toLowerCase();

  const ldFaqs = jsonLdFaqs($);

  // Cloudflare e-mail obfuscation: restore the published address.
  $('[data-cfemail]').each((_, el) => {
    const hex = $(el).attr('data-cfemail') || '';
    const key = parseInt(hex.slice(0, 2), 16);
    let out = '';
    for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
    if (/^[^@\s]+@[^@\s]+$/.test(out)) $(el).replaceWith(out);
  });

  // --- structural cleaning -------------------------------------------------
  $('*').contents().filter((_, n) => n.type === 'comment').remove();
  $(DROP_TAGS).remove();
  // Collapsed accordions and "call us" pop-ups hold real content, so hidden
  // elements are deliberately kept; only landmark chrome is dropped.
  $('[role="navigation"],[role="banner"],[role="contentinfo"],[role="search"]').remove();
  $('[class]').each((_, el) => {
    const cls = $(el).attr('class') || '';
    if (isChrome(cls)) $(el).remove();
  });

  const blocks = [];
  const seen = new Set();
  const push = (b) => {
    const key = b.t + '|' + (b.text || b.q || JSON.stringify(b.items || b.rows));
    if (seen.has(key)) return; // desktop/mobile duplicates of the same block
    seen.add(key);
    blocks.push(b);
  };

  // --- FAQ accordions ------------------------------------------------------
  const faqSeen = new Set();
  $('.faq-item, [class*="accordion-item"], [class*="accordion__item"], details').each((_, el) => {
    const $el = $(el);
    const qEl = $el.find('.faq-question, [class*="accordion-header"], [class*="accordion__header"], [class*="accordion-title"], summary').first();
    const aEl = $el.find('.faq-answer, [class*="accordion-body"], [class*="accordion__panel"], [class*="accordion-content"], [class*="accordion-collapse"]').first();
    if (!qEl.length || !aEl.length) return;
    const q = textOf($, qEl[0]).replace(/\n+/g, ' ');
    const aBlocks = [];
    walkBlocks($, aEl[0], (b) => aBlocks.push(b));
    if (q && aBlocks.length) {
      faqSeen.add(q.toLowerCase());
      $el.attr('data-saathi-faq', String(blocks.length));
      $el.data('faq', { t: 'faq', q, parts: aBlocks });
    }
  });

  // --- ordered walk --------------------------------------------------------
  const root = $('main').length ? $('main').first()[0] : $('body')[0];
  if (root) {
    walkBlocks($, root, push, (el) => {
      const faq = $(el).data('faq');
      if (faq) { push(faq); return true; }
      return false;
    });
  }

  // JSON-LD FAQs not already present in the visible DOM.
  for (const f of ldFaqs) if (!faqSeen.has(f.q.toLowerCase())) push({ t: 'faq', q: f.q, parts: [{ t: 'p', text: f.a }] });

  const text = blocksToText(blocks);
  return { title, description, canonical, lang, robots, blocks, text, contentHash: sha(text) };
}

// Depth-first walk emitting blocks in document order.
function walkBlocks($, root, emit, intercept) {
  let buf = '';
  const flush = () => {
    const t = cleanText(buf).replace(/\n+/g, ' ');
    buf = '';
    if (t.length >= 2) emit({ t: 'p', text: t });
  };
  const walk = (node) => {
    if (node.type === 'text') { buf += node.data; return; }
    if (node.type !== 'tag') return;
    const tag = node.name;
    if (intercept && intercept(node)) { flush(); return; }
    if (/^h[1-6]$/.test(tag)) {
      flush();
      const t = textOf($, node).replace(/\n+/g, ' ');
      if (t) emit({ t: 'h', level: Number(tag[1]), text: t });
      return;
    }
    if (tag === 'table') {
      flush();
      const rows = tableRows($, node);
      if (rows.length === 1 && rows[0].length === 1) emit({ t: 'p', text: rows[0][0] });
      else if (rows.length && rows.every((r) => r.length === 1)) {
        // single-column "table" is really a titled list
        emit({ t: 'list', title: rows[0][0], items: rows.slice(1).map((r) => r[0]).filter(Boolean) });
      } else if (rows.length) emit({ t: 'table', rows });
      return;
    }
    if (tag === 'ul' || tag === 'ol') {
      flush();
      const items = [];
      $(node).children('li').each((_, li) => {
        const t = textOf($, li).replace(/\n+/g, ' ');
        if (t) items.push(t);
      });
      if (items.length) emit({ t: 'list', items });
      else for (const c of node.children || []) walk(c);
      return;
    }
    if (tag === 'br') { buf += '\n'; return; }
    if (tag === 'img') return;
    const block = BLOCK_TAGS.has(tag);
    if (block) flush();
    // adjacent links / buttons are separate items, not one run-on word
    const spaced = tag === 'a' || tag === 'label';
    if (spaced) buf += ' ';
    for (const c of node.children || []) walk(c);
    if (spaced) buf += ' ';
    if (block) flush();
  };
  walk(root);
  flush();
}

export function blockText(b) {
  switch (b.t) {
    case 'h': return b.text;
    case 'p': return b.text;
    case 'list': return (b.title ? b.title + ': ' : '') + b.items.join('; ');
    case 'table': return b.rows.map((r) => r.join(' | ')).join('\n');
    case 'faq': return b.q + '\n' + (b.parts || []).map(blockText).join('\n');
    default: return '';
  }
}

export function blocksToText(blocks) {
  return blocks.map(blockText).filter(Boolean).join('\n');
}

// Stable identity of a block, used for cross-page boilerplate detection.
export function blockKey(b) {
  return sha(b.t + '|' + blockText(b).toLowerCase().replace(/\s+/g, ' ')).slice(0, 16);
}
