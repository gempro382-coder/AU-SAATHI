// Conflict register.
//
// Two approved pages can disagree: a rate is updated on the product page but
// not on a campaign page or an old blog post. We detect that mechanically:
//
//   value_mismatch  the same sentence / table row appears on two pages with
//                   different numbers ("FD rates up to #% p.a." -> 7.40 vs 7.25)
//   near_duplicate  two near-identical pages (SimHash) whose numbers differ
//
// Conflicts go to a human owner in the admin console. Until resolved, the
// answer engine prefers the more recently updated page and tells the customer
// that the sources disagree.
import { getDb, now, tx, getSetting } from '../db.js';
import { sha } from './extract.js';

const NUM = /(?:₹|rs\.?|inr)?\s?\d[\d,]*(?:\.\d+)?\s?(?:%|percent|crores?|cr\b|lakhs?|lacs?|days?|months?|years?|bps|x\b)?/gi;
const FIN = /(interest|rate|fee|fees|charge|charges|balance|limit|penalty|cashback|reward|tenure|emi|deposit|amb|aqb|p\.a|per annum|₹|%|annual|minimum|maximum|upto|up to)/i;
const DATEISH = /\b(19|20)\d{2}\b|\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;

function facts(text) {
  const out = [];
  for (const raw of text.split(/\n|(?<=[.!?])\s+/)) {
    const line = raw.replace(/^[-•\s]+|^(Q|A):\s*/g, '').trim();
    if (line.length < 28 || line.length > 220 || !FIN.test(line) || DATEISH.test(line)) continue;
    const nums = (line.match(NUM) || []).map((n) => n.replace(/[\s,]/g, '').toLowerCase()).filter((n) => /\d/.test(n));
    if (nums.length < 1 || nums.length > 4) continue;
    const label = line.toLowerCase().replace(NUM, ' # ').replace(/[^\p{L}#]+/gu, ' ').replace(/\s+/g, ' ').trim();
    if (label.split(' ').filter((w) => w.length > 2 && w !== '#').length < 5) continue;
    out.push({ label, value: nums.join(' / '), line });
  }
  return out;
}

const SUBJECT = /\b(savings account|current account|salary account|fixed deposits?|recurring deposits?|term deposits?|fd|rd|credit card|debit card|[a-z]+ loans?|locker|mclr|repo rate|senior citizens?)\b/i;
const titleTokens = (t) => new Set(String(t || '').toLowerCase().split('|')[0].split(/[^a-z0-9+]+/).filter((w) => w.length > 1 && !/^(au|small|finance|bank|the|and|for|of|with|online|apply|in|to|a)$/.test(w)));
function titleSim(a, b) {
  const x = titleTokens(a); const y = titleTokens(b);
  if (!x.size || !y.size) return 0;
  let inter = 0; for (const t of x) if (y.has(t)) inter++;
  return inter / (x.size + y.size - inter);
}
const slugTokens = (url) => new Set(new URL(url).pathname.toLowerCase().split(/[/\-_]+/).filter((t) => t.length > 2 && !/^(personal|banking|business|campaign|blogs?|support|the|and|for|with|how)$/.test(t)));

// Posts, market notes, press and monthly campaign terms are snapshots in time: two of them
// stating different figures is history, not a contradiction a customer could act on.
const DATED = /\/(blogs|research|media|news|investors|reports|campaign|campaigns|events|about-us)\/|\/investment\/note-/i;

export function detectConflicts({ nearPairs = [] } = {}) {
  const db = getDb();
  const snap = getSetting('active_snapshot');
  if (!snap) return { open: 0, created: 0, autoResolved: 0 };
  const rows = db.prepare(`SELECT sp.url, u.lastmod, v.title, c.text, c.heading FROM snapshot_pages sp
    JOIN chunks c ON c.version_id = sp.version_id JOIN page_versions v ON v.id = sp.version_id
    LEFT JOIN urls u ON u.url = sp.url WHERE sp.snapshot_id = ?`).all(snap);

  const byLabel = new Map(); // label -> Map(url -> {value,line,lastmod,heading})
  for (const r of rows) {
    if (DATED.test(r.url)) continue;
    for (const f of facts(r.text)) {
      let m = byLabel.get(f.label);
      if (!m) byLabel.set(f.label, (m = new Map()));
      if (!m.has(r.url)) m.set(r.url, { value: f.value, line: f.line, lastmod: r.lastmod, heading: r.heading, title: r.title });
    }
  }

  const found = [];
  for (const [label, m] of byLabel) {
    if (m.size < 2 || m.size > 12) continue; // >12 pages sharing a sentence = a generic template, not a fact
    const values = new Map();
    for (const [url, f] of m) (values.get(f.value) || values.set(f.value, []).get(f.value)).push({ url, ...f });
    if (values.size < 2) continue;
    const groups = [...values.values()].sort((a, b) => (b[0].lastmod || '').localeCompare(a[0].lastmod || ''));
    const a = groups[0][0]; const b = groups[1][0];
    const ta = slugTokens(a.url); const shared = [...slugTokens(b.url)].filter((t) => ta.has(t)).length;
    // Two different product pages legitimately quote different figures in the
    // same sentence template. Only flag when the sentence names its own
    // subject, or when both pages are about the same thing.
    const explicit = SUBJECT.test(a.line);
    const sameTopic = titleSim(a.title, b.title) >= 0.6;
    if (!explicit && !sameTopic) continue;
    found.push({
      kind: 'value_mismatch',
      fingerprint: sha(`vm|${label}|${[a.url, b.url].sort().join('|')}`).slice(0, 24),
      subject: a.line.slice(0, 160),
      url_a: a.url, url_b: b.url,
      detail: { label, severity: sameTopic || (explicit && shared) ? 'high' : 'review', a: { value: a.value, line: a.line, lastmod: a.lastmod, heading: a.heading }, b: { value: b.value, line: b.line, lastmod: b.lastmod, heading: b.heading }, pages: m.size, newer: (a.lastmod || '') >= (b.lastmod || '') ? a.url : b.url },
    });
  }

  for (const p of nearPairs) {
    const text = (vid) => db.prepare('SELECT text FROM chunks WHERE version_id=?').all(vid).map((r) => r.text).join('\n');
    const nums = (t) => new Set((t.match(NUM) || []).map((n) => n.replace(/[\s,]/g, '').toLowerCase()).filter((n) => /\d/.test(n)));
    const na = nums(text(p.keepVersion)); const nb = nums(text(p.aliasVersion));
    const onlyA = [...na].filter((n) => !nb.has(n)); const onlyB = [...nb].filter((n) => !na.has(n));
    if (!onlyA.length && !onlyB.length) continue;
    found.push({
      kind: 'near_duplicate',
      fingerprint: sha(`nd|${[p.keep, p.alias].sort().join('|')}`).slice(0, 24),
      subject: 'Near-duplicate pages carry different figures',
      url_a: p.keep, url_b: p.alias,
      detail: { severity: 'high', onlyA: onlyA.slice(0, 12), onlyB: onlyB.slice(0, 12), newer: p.keep },
    });
  }

  // high-severity first, bounded so the register stays reviewable
  found.sort((x, y) => (x.detail.severity === 'high' ? 0 : 1) - (y.detail.severity === 'high' ? 0 : 1));
  const keep = found.slice(0, 400);
  let created = 0; let autoResolved = 0;
  const t = now();
  tx(() => {
    const seen = new Set();
    for (const c of keep) {
      seen.add(c.fingerprint);
      const ex = db.prepare('SELECT id, status FROM conflicts WHERE fingerprint=?').get(c.fingerprint);
      if (ex) db.prepare('UPDATE conflicts SET last_seen=?, detail=?, subject=? WHERE id=?').run(t, JSON.stringify(c.detail), c.subject, ex.id);
      else {
        db.prepare('INSERT INTO conflicts(kind, fingerprint, subject, url_a, url_b, detail, status, first_seen, last_seen) VALUES(?,?,?,?,?,?,?,?,?)')
          .run(c.kind, c.fingerprint, c.subject, c.url_a, c.url_b, JSON.stringify(c.detail), 'open', t, t);
        created++;
      }
    }
    // a conflict that no longer reproduces was fixed at the source
    for (const o of db.prepare("SELECT id, fingerprint FROM conflicts WHERE status='open'").all()) {
      if (!seen.has(o.fingerprint)) {
        db.prepare("UPDATE conflicts SET status='resolved', resolved_by='auto (no longer detected)', resolved_at=? WHERE id=?").run(t, o.id);
        autoResolved++;
      }
    }
  });
  const open = db.prepare("SELECT COUNT(*) n FROM conflicts WHERE status='open'").get().n;
  return { open, created, autoResolved };
}

/** Open conflicts indexed by URL, for the answer engine. */
export function openConflictsByUrl() {
  const map = new Map();
  for (const c of getDb().prepare("SELECT * FROM conflicts WHERE status='open'").all()) {
    const item = { id: c.id, kind: c.kind, subject: c.subject, url_a: c.url_a, url_b: c.url_b, detail: JSON.parse(c.detail || '{}') };
    for (const u of [c.url_a, c.url_b]) if (u) (map.get(u) || map.set(u, []).get(u)).push(item);
  }
  return map;
}
