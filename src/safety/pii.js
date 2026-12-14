// PII and credential detection / redaction.
//
// Runs BEFORE anything is logged, cached, embedded or sent to a model, so raw
// identifiers never leave the request handler. Checksums (Luhn, Verhoeff) keep
// false positives low: a loan amount is not a card number.

const luhn = (digits) => {
  let sum = 0; let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d; alt = !alt;
  }
  return sum % 10 === 0;
};

// Verhoeff checksum (Aadhaar)
const D = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]];
const P = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]];
const verhoeff = (digits) => {
  let c = 0;
  [...digits].reverse().forEach((ch, i) => { c = D[c][P[i % 8][Number(ch)]]; });
  return c === 0;
};

// Devanagari digits -> ASCII so "१२३४" is treated like "1234".
const asciiDigits = (s) => s.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));

const SECRET_WORD = '(otp|o\\.t\\.p|one[ -]?time[ -]?password|pin|mpin|m-pin|tpin|atm pin|upi pin|cvv|cvc|cvv2|password|passcode|paasword|pasword|pwd|ओटीपी|पिन|पासवर्ड|सीवीवी)';

const DETECTORS = [
  { type: 'card_number', secret: true, re: /(?<![\d.])(?:\d[ -]?){13,19}(?![\d.])/g, check: (m) => { const d = m.replace(/\D/g, ''); return d.length >= 13 && d.length <= 19 && luhn(d) && !/^0+$/.test(d); } },
  { type: 'aadhaar', secret: true, re: /(?<![\d.])[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?![\d.])/g, check: (m) => verhoeff(m.replace(/\D/g, '')) },
  // a number the customer themself calls Aadhaar / PAN is treated as one even if the checksum or format is off
  { type: 'aadhaar', secret: true, re: /(?:\b(?:aadhaar|aadhar|adhaar|adhar|uid)\b|आधार).{0,20}?((?:\d[ -]?){11}\d)/gi, group: 1 },
  { type: 'pan', secret: true, re: /(?:\bpan\b|पैन).{0,15}?\b([A-Za-z]{5}\d{4}[A-Za-z])\b/gi, group: 1 },
  // Devanagari keywords: JavaScript's \b does not see Devanagari letters as word characters
  { type: 'credential', secret: true, re: /(?:ओटीपी|ओ\.टी\.पी|पिन|पासवर्ड|सीवीवी)\s*(?:नंबर|कोड)?\s*(?:है|:|=|-)?\s*([A-Za-z0-9@#$%^&*!_.-]*\d[A-Za-z0-9@#$%^&*!_.-]*)/g, group: 1 },
  { type: 'pan', secret: true, re: /\b[A-Za-z]{3}[PCHABGJLFTpchabgjlft][A-Za-z]\d{4}[A-Za-z]\b/g },
  // "my otp is 482913", "pin: 1234", "cvv 123", "password = Hunter2!"
  { type: 'credential', secret: true, re: new RegExp(`\\b${SECRET_WORD}\\b\\s*(?:is|hai|h|:|=|-|number|no\\.?|code|है)?\\s*[:=-]?\\s*([A-Za-z0-9@#$%^&*!_.-]*\\d[A-Za-z0-9@#$%^&*!_.-]*)`, 'gi'), group: 2 },
  { type: 'credential', secret: true, re: new RegExp(`\\b(\\d{3,8})\\s*(?:is|hai|है)?\\s*(?:my|mera|meri|मेरा|मेरी)?\\s*${SECRET_WORD}\\b`, 'gi'), group: 1 },
  { type: 'credential', secret: true, re: /\b(?:password|passcode|pwd|पासवर्ड)\s*(?:is|hai|:|=|है)\s*(\S{4,})/gi, group: 1 },
  { type: 'account_number', secret: true, re: /\b(?:a\/c|acc(?:oun)?t?|account|khata|khaata|खाता|loan|customer id|cust id|cif|crn)\s*(?:no\.?|number|num|nambar|नंबर|id)?\s*(?:is|hai|:|=|-|है)?\s*#?\s*(\d{8,18})\b/gi, group: 1 },
  { type: 'account_number', secret: true, re: /(?<![\d.,₹])\d{11,18}(?![\d.,])/g, check: (m) => !luhn(m) },
  { type: 'ifsc', secret: false, re: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g },
  { type: 'upi_id', secret: false, re: /\b[\w.-]{2,}@(?:ok\w+|ybl|ibl|axl|paytm|upi|apl|aubank|oksbi|okaxis|okhdfcbank|okicici)\b/gi },
  { type: 'email', secret: false, re: /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g },
  { type: 'phone', secret: false, re: /(?<![\d.])(?:\+?91[ -]?)?[6-9]\d{4}[ -]?\d{5}(?![\d.])/g, check: (m, ctx) => !/1800|1860/.test(m.slice(0, 5)) && !/(₹|rs\.?|rupees?|inr|lakh|crore)\s*$/i.test(ctx.before) },
  { type: 'date_of_birth', secret: false, re: /\b(?:dob|date of birth|born on|janm ?tithi|जन्म)\s*(?:is|hai|:|-)?\s*(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4})/gi, group: 1 },
];

const LABEL = { card_number: 'CARD', aadhaar: 'AADHAAR', pan: 'PAN', credential: 'SECRET', account_number: 'ACCOUNT', ifsc: 'IFSC', upi_id: 'UPI', email: 'EMAIL', phone: 'PHONE', date_of_birth: 'DOB' };

/**
 * @returns {{text:string, types:string[], secrets:boolean, count:number}}
 *   text    the input with every detected value replaced by a [TYPE] marker
 *   secrets true when a credential-class value (card, Aadhaar, PIN/OTP/CVV, account) was present
 */
export function redact(input) {
  let text = asciiDigits(String(input || ''));
  const types = new Set(); let secrets = false; let count = 0;
  for (const det of DETECTORS) {
    text = text.replace(det.re, (...args) => {
      const match = args[0];
      const offset = args[args.length - 2];
      const whole = args[args.length - 1];
      const value = det.group ? args[det.group] : match;
      if (!value) return match;
      if (/^\[[A-Z]+\]$/.test(value)) return match;
      if (det.check && !det.check(value, { before: whole.slice(Math.max(0, offset - 12), offset) })) return match;
      types.add(det.type); count++;
      if (det.secret) secrets = true;
      return det.group ? match.replace(value, `[${LABEL[det.type]}]`) : `[${LABEL[det.type]}]`;
    });
  }
  return { text, types: [...types], secrets, count };
}

/** True when, after redaction, there is still a real question left to answer. */
export function hasQuestionLeft(redacted) {
  const rest = redacted.replace(/\[[A-Z]+\]/g, ' ').replace(new RegExp(SECRET_WORD, 'gi'), ' ')
    .replace(/\b(my|mera|meri|is|hai|number|no|the|and|aur|ye|yeh|here|this|its|it's)\b/gi, ' ').replace(/[^\p{L}]+/gu, ' ').trim();
  // "what is the FD rate" survives as [what, FD, rate]; "here it is" does not
  return rest.split(/\s+/).filter((w) => w.length >= 2).length >= 2;
}

/** Output-side check: the assistant must never echo identifiers or secrets. */
export function scrubOutput(text) {
  const r = redact(text);
  // published support e-mail addresses and toll-free numbers are public content, keep them
  if (!r.secrets) return { text, leaked: false };
  return { text: r.text, leaked: true, types: r.types };
}
