// Runtime configuration: everything an administrator may change WITHOUT a
// deploy (branding, suggested questions, guided journeys, support channels,
// answer-contract thresholds, kill switch). Each save is an immutable version;
// rollback re-activates an earlier version.
import config from '../config.js';
import { getDb, now, getSetting, setSetting, audit } from '../db.js';

const SITE = 'https://www.au.bank.in';

export const DEFAULT_RUNTIME = {
  enabled: true,                       // kill switch: false -> widget falls back to site search
  fallbackUrl: `${SITE}/support/contact-us`, // where the widget sends customers when disabled
  widget: {
    brandName: 'AU Saathi',
    tagline: { en: 'Answers from au.bank.in, with sources', hi: 'au.bank.in से जवाब, स्रोत के साथ', hinglish: 'au.bank.in se jawab, source ke saath' },
    primaryColor: '#5B2A86',
    accentColor: '#F26B1D',
    position: 'bottom-right',          // bottom-right | bottom-left
    languages: ['en', 'hi', 'hinglish'],
    defaultLanguage: 'auto',
    voiceInput: true,
    voiceOutput: true,
    suggested: {
      en: ['What documents do I need to open a savings account?', 'What are the current FD interest rates?', 'Compare AU savings accounts', 'How do I contact customer care?'],
      hi: ['बचत खाता खोलने के लिए कौन से दस्तावेज़ चाहिए?', 'एफडी की ब्याज दरें क्या हैं?', 'ग्राहक सेवा से कैसे संपर्क करें?', 'शुल्क की सूची कहाँ मिलेगी?'],
      hinglish: ['Savings account kholne ke liye kya documents chahiye?', 'FD ka interest rate kya hai?', 'Customer care se kaise baat karu?', 'Schedule of charges kahan milega?'],
    },
    journeys: [
      { id: 'open-account', icon: 'account', title: { en: 'Open an account', hi: 'खाता खोलें', hinglish: 'Account kholein' },
        questions: { en: ['Which savings accounts does AU Bank offer?', 'What documents are required to open a savings account?', 'How do I open a savings account online?'],
          hi: ['AU बैंक कौन से बचत खाते देता है?', 'बचत खाता खोलने के लिए कौन से दस्तावेज़ चाहिए?', 'ऑनलाइन बचत खाता कैसे खोलें?'],
          hinglish: ['AU Bank me kaun kaun se savings account hain?', 'Savings account ke liye kya documents chahiye?', 'Online savings account kaise khole?'] } },
      { id: 'rates-charges', icon: 'percent', title: { en: 'Rates & charges', hi: 'दरें और शुल्क', hinglish: 'Rates aur charges' },
        questions: { en: ['What is the savings account interest rate?', 'What are the FD interest rates for senior citizens?', 'Where can I find the latest schedule of charges?'],
          hi: ['बचत खाते पर ब्याज दर क्या है?', 'वरिष्ठ नागरिकों के लिए एफडी की ब्याज दर क्या है?', 'शुल्क की ताज़ा सूची कहाँ मिलेगी?'],
          hinglish: ['Savings account ka interest rate kya hai?', 'Senior citizen ke liye FD rate kya hai?', 'Latest schedule of charges kahan milega?'] } },
      { id: 'cards', icon: 'card', title: { en: 'Cards', hi: 'कार्ड', hinglish: 'Cards' },
        questions: { en: ['Which credit cards does AU Bank offer?', 'How do I block a lost debit card?', 'What is the credit card customer care number?'],
          hi: ['AU बैंक कौन से क्रेडिट कार्ड देता है?', 'खोया हुआ डेबिट कार्ड कैसे ब्लॉक करें?', 'क्रेडिट कार्ड ग्राहक सेवा नंबर क्या है?'],
          hinglish: ['AU Bank ke kaun se credit card hain?', 'Debit card kho gaya, block kaise kare?', 'Credit card customer care number kya hai?'] } },
      { id: 'help', icon: 'help', title: { en: 'Get help', hi: 'मदद लें', hinglish: 'Madad lein' },
        questions: { en: ['How do I contact customer care?', 'How do I raise a complaint?', 'I am unable to complete a process. What should I do next?'],
          hi: ['ग्राहक सेवा से कैसे संपर्क करें?', 'शिकायत कैसे दर्ज करें?', 'मेरी प्रक्रिया पूरी नहीं हो रही, अब क्या करूँ?'],
          hinglish: ['Customer care se kaise contact kare?', 'Complaint kaise raise kare?', 'Process complete nahi ho raha, ab kya karu?'] } },
    ],
  },
  // Official channels the assistant hands customers to. Every entry is public
  // information taken from the bank's own contact page (source recorded).
  channels: {
    source: `${SITE}/support/contact-us`,
    phone: { label: 'Banking customer care (toll-free, 24x7)', value: '1800 1200 1200', href: 'tel:180012001200' },
    cardsPhone: { label: 'Credit card customer care (toll-free)', value: '1800 1200 1500', href: 'tel:180012001500' },
    contactPage: { label: 'Contact us', href: `${SITE}/support/contact-us` },
    complaintPage: { label: 'Raise a complaint', href: `${SITE}/support/contact-us/raise-complaint` },
    branchLocator: { label: 'Find a branch', href: `${SITE}/branch-locator` },
    videoBanking: { label: 'Video Banking', href: `${SITE}/personal-banking/digital-banking/video-banking` },
    netBanking: { label: 'AU 0101 NetBanking', href: `${SITE}/personal-banking/digital-banking/au-0101/au-0101-netbanking` },
    app: { label: 'AU 0101 App', href: `${SITE}/personal-banking/digital-banking/au-0101-app` },
  },
  answer: {
    minEvidence: config.retrieval.minEvidence,
    weakEvidence: config.retrieval.weakEvidence,
    maxCitations: 3,
    showDebug: false,
  },
};

let cache = null;

function deepMerge(base, over) {
  if (Array.isArray(base) || Array.isArray(over) || typeof base !== 'object' || typeof over !== 'object' || !base || !over) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over)) out[k] = deepMerge(base[k], over[k]);
  return out;
}

export function getRuntime() {
  if (cache) return cache;
  const db = getDb();
  const id = getSetting('active_config');
  const row = id ? db.prepare('SELECT * FROM config_versions WHERE id=?').get(id) : null;
  // stored versions are merged over defaults so new fields get sane values
  cache = { version: row ? row.id : 0, ...deepMerge(DEFAULT_RUNTIME, row ? JSON.parse(row.body) : {}) };
  return cache;
}

const HEX = /^#[0-9a-fA-F]{6}$/;
function validate(body) {
  const errs = [];
  if (typeof body !== 'object' || !body) return ['config must be an object'];
  const w = body.widget || {};
  if (w.primaryColor && !HEX.test(w.primaryColor)) errs.push('widget.primaryColor must be #rrggbb');
  if (w.accentColor && !HEX.test(w.accentColor)) errs.push('widget.accentColor must be #rrggbb');
  if (w.position && !['bottom-right', 'bottom-left'].includes(w.position)) errs.push('widget.position invalid');
  const a = body.answer || {};
  for (const k of ['minEvidence', 'weakEvidence']) if (a[k] !== undefined && !(a[k] >= 0 && a[k] <= 1)) errs.push(`answer.${k} must be between 0 and 1`);
  if (a.minEvidence !== undefined && a.weakEvidence !== undefined && a.minEvidence > a.weakEvidence) errs.push('answer.minEvidence must be <= answer.weakEvidence');
  for (const [k, ch] of Object.entries(body.channels || {})) {
    if (k === 'source') continue;
    if (ch && ch.href && !/^(https:\/\/([\w-]+\.)*au\.bank\.in(\/|$)|tel:|mailto:[^@]+@aubank\.in$|https:\/\/api\.whatsapp\.com\/)/.test(ch.href)) errs.push(`channels.${k}.href must be an official AU Bank link`);
  }
  if (JSON.stringify(body).length > 200_000) errs.push('config too large');
  return errs;
}

export function saveRuntime(body, actor, note) {
  const errs = validate(body);
  if (errs.length) throw Object.assign(new Error(errs.join('; ')), { statusCode: 400 });
  const db = getDb();
  const id = Number(db.prepare('INSERT INTO config_versions(created_at, actor, note, body) VALUES(?,?,?,?)').run(now(), actor || null, note || null, JSON.stringify(body)).lastInsertRowid);
  setSetting('active_config', id);
  cache = null;
  audit(actor, 'config.save', { version: id, note });
  return getRuntime();
}

export function activateRuntime(id, actor) {
  const db = getDb();
  if (id !== 0 && !db.prepare('SELECT id FROM config_versions WHERE id=?').get(id)) throw Object.assign(new Error('config version not found'), { statusCode: 404 });
  const previous = getSetting('active_config') || 0;
  setSetting('active_config', id);
  cache = null;
  audit(actor, 'config.activate', { from: previous, to: id });
  return getRuntime();
}

export function listRuntimeVersions() {
  return { active: getSetting('active_config') || 0, versions: getDb().prepare('SELECT id, created_at, actor, note FROM config_versions ORDER BY id DESC LIMIT 50').all() };
}

/** The subset that is safe to hand to any browser. */
export function publicRuntime() {
  const r = getRuntime();
  return { version: r.version, enabled: r.enabled, fallbackUrl: r.fallbackUrl, widget: r.widget, channels: r.channels };
}
