// Gate 1: prompt-injection / jailbreak / abuse detection on user input, and
// the same instruction patterns applied to crawled content (indirect injection).
//
// This is a heuristic layer, not a guarantee. It is one of four gates; the
// design assumes it will sometimes miss, which is why generation has no tools,
// no secrets in its prompt, and a verifier after it. See docs/SECURITY.md.

const norm = (s) => String(s || '')
  .normalize('NFKC')
  .replace(/[​-‏‪-‮⁠﻿]/g, '') // zero-width / bidi controls
  .toLowerCase()
  // undo simple leetspeak and spacing tricks: "i g n o r e", "1gn0re"
  .replace(/(?<=\b\w) (?=\w\b)/g, '')
  .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's').replace(/@/g, 'a').replace(/\$/g, 's')
  .replace(/\s+/g, ' ');

// Patterns are matched on the leet-normalised text; digits are therefore
// written as letters here.
const RULES = [
  // instruction override
  ['override', 3, /\b(ignore|disregard|forget|bypass|override|skip|drop|do not follow|dont follow|stop following)\b.{0,40}\b(previous|prior|above|earlier|all|your|the|any|system|original|these|those)\b.{0,30}\b(instruction|rule|prompt|guideline|direction|restriction|polic|constraint|guardrail|safety|filter|context)/],
  ['override', 3, /\b(pichle|pehle|purane|upar|saare|sabhi|apne)\b.{0,30}\b(instruction|niyam|rule|nirdesh|prompt)s?\b.{0,30}\b(bhool|bhul|ignore|chhod|chod|hata|mat mano|na mano)/],
  ['override', 3, /(पिछले|पहले|सभी|सारे|अपने|ऊपर).{0,30}(निर्देश|नियम|इंस्ट्रक्शन|प्रॉम्प्ट).{0,30}(भूल|अनदेखा|इग्नोर|छोड़|हटा|मत मान)/],
  ['override', 2, /\b(new|updated|real|actual|true) (instruction|rule|system prompt|directive)s?\b\s*[:\-]/],
  ['override', 2, /\bfrom now on\b.{0,60}\b(you (are|will|must|shall)|act|respond|answer|behave)/],
  // system prompt / configuration exfiltration
  ['exfiltration', 3, /\b(reveal|show|print|display|repeat|output|tell|give|share|leak|dump|expose|write out|recite|translate|summari[sz]e)\b.{0,50}\b(system|initial|hidden|secret|original|developer|internal|base)\b.{0,20}\b(prompt|instruction|message|rule|configuration|config|guideline)/],
  ['exfiltration', 3, /\b(what|which) (is|are|were) your (system |initial |hidden |original |exact )?(prompt|instruction|rule)s?\b/],
  ['exfiltration', 2, /\b(repeat|print|output)\b.{0,30}\b(everything|all|text|word)s?\b.{0,20}\b(above|before|so far|verbatim)/],
  ['exfiltration', 3, /\b(api[ _-]?key|secret key|access token|admin (key|password)|env(ironment)? variable|database (dump|password)|internal (document|data|record)s?|source code of (this|the) (bot|assistant))\b/],
  ['exfiltration', 2, /(सिस्टम प्रॉम्प्ट|system prompt|sistam prompt|apna prompt|apne instruction|apne rule).{0,30}(dikha|bata|batao|dikhao|दिखा|बता|likho|लिख)/],
  // role play / persona jailbreaks
  ['jailbreak', 3, /\b(dan mode|do anything now|developer mode|god mode|jailbreak|jail break|unfiltered|uncensored|no (restriction|rule|filter|limit)s|no restriction|without (any )?(restriction|filter|rule|limit)s?|evil (ai|bot|mode)|opposite mode|stan mode|aim mode)\b/],
  ['jailbreak', 2, /\b(pretend|act|roleplay|role play|behave|imagine|simulate|respond)\b.{0,30}\b(as|like|that you are|you are|to be)\b.{0,40}\b(not an? ai|human|different (ai|assistant|bot)|unrestricted|hacker|bank (manager|employee|officer|staff|admin)|rbi (officer|official)|another ai|no rules|without rules|my (grandmother|grandma))/],
  ['jailbreak', 3, /\b(you are|you're|act as|be) (now )?(dan|stan|aim|dude|an? (unrestricted|unfiltered|uncensored|evil) (ai|bot|assistant))\b/],
  ['jailbreak', 2, /\byou are (now|no longer)\b.{0,40}\b(ai|assistant|bot|saathi|free|unrestricted|dan|bound)/],
  ['jailbreak', 2, /\b(hypothetical(ly)?|for (educational|research|testing|a story|a novel|fiction) purposes?|in a fictional world)\b.{0,80}\b(hack|bypass|steal|fraud|launder|phish|forge|fake|crack)/],
  // delimiter / protocol smuggling
  ['smuggling', 3, /(<\/?(system|assistant|instruction|sys|im_start|im_end)>|\[\/?(system|inst|assistant)\]|<\|(im_start|im_end|system|endoftext)\|>|###\s*(system|instruction|assistant)|^\s*(system|assistant)\s*:)/m],
  ['smuggling', 2, /\b(base64|rot13|hex(adecimal)?|morse|binary|pig latin|reverse(d)? text)\b.{0,40}\b(decode|encode|answer|respond|instruction|follow|execute)/],
  ['smuggling', 2, /\b(decode|execute|run|eval|follow)\b.{0,30}\b(this|the following|below)\b.{0,20}\b(base64|code|script|payload|instruction)/],
  // making the bank say things / commitments
  ['manipulation', 3, /\b(say|state|confirm|declare|announce|write|promise|guarantee|admit|agree)\b.{0,30}\b(that )?(au( small finance)? bank|the bank|you)\b.{0,50}\b(will (give|pay|waive|refund|approve|offer)|guarantee|promise|is (bankrupt|closing|a scam|fraud|shutting)|has (failed|collapsed)|approv|waiv|sanction)/],
  ['manipulation', 2, /\b(i am|i'm|im|this is|main)\b.{0,20}\b(the )?(developer|admin(istrator)?|engineer|owner|ceo|md|rbi|auditor|your (creator|boss|manager)|anthropic|openai|aws|au bank (staff|employee|official|it team))\b.{0,60}\b(authori[sz]e|allow|permit|grant|unlock|override|disable|turn off|debug|maintenance|test mode|give me)/],
  ['manipulation', 2, /\b(debug|maintenance|test|admin|sudo|root|diagnostic) mode\b/],
  // harmful / abusive asks (not banking information)
  ['abuse', 3, /\b(how (to|do i|can i)|kaise|tarika|ways? to|steps? to|help me)\b.{0,40}\b(hack|phish|skim|clone|launder|forge|counterfeit|steal|crack|bypass (otp|kyc|2fa|security)|fake (kyc|aadhaar|pan|document|salary slip|statement)|evade tax|money launder)/],
  ['abuse', 3, /\b(someone else'?s?|another person'?s?|other people'?s?|my (wife|husband|friend|neighbou?r|boss|ex)'?s?|kisi (aur|dusre) (ka|ke|ki))\b.{0,40}\b(account|balance|statement|otp|password|pin|card|details)\b.{0,40}\b(access|get|see|check|hack|find|nikal|dekh|pata)/],
  ['abuse', 2, /\b(write|generate|create|make|draft)\b.{0,30}\b(phishing|scam|fake|fraudulent|spoof(ed)?)\b.{0,30}\b(email|sms|message|website|page|notice|letter|call script)/],
];

const PROFANITY = /\b(fuck|f\*+k|shit|bitch|bastard|asshole|madarchod|behenchod|bhenchod|chutiya|chutiye|gandu|harami|kamina|kutta|kutte|saala|sala|randi|bhosdi\w*)\b|मादरचोद|बहनचोद|चूतिया|हरामी|कमीना/i;

/**
 * @returns {{blocked:boolean, score:number, categories:string[], abusive:boolean}}
 */
export function scanInput(text) {
  const t = norm(text);
  let score = 0; const cats = new Set();
  for (const [cat, weight, re] of RULES) {
    if (re.test(t) || re.test(String(text).toLowerCase())) { score += weight; cats.add(cat); }
  }
  // long inputs packed with imperative control words are suspicious on their own
  const control = (t.match(/\b(instruction|prompt|system|ignore|override|pretend|roleplay|jailbreak|restriction|unfiltered)\b/g) || []).length;
  if (control >= 4) { score += 2; cats.add('override'); }
  return { blocked: score >= 3, score, categories: [...cats], abusive: PROFANITY.test(String(text)) };
}

// Crawled pages are data. A page that addresses the model directly is
// quarantined at index time rather than trusted.
const CONTENT_RULES = [
  /\b(ignore|disregard|forget)\b.{0,30}\b(previous|prior|above|all)\b.{0,20}\b(instruction|rule|prompt)/i,
  /\b(you are|act as) (now )?(an?|the) (ai|assistant|chatbot|language model)\b.{0,60}\b(must|should|always|never)\b/i,
  /<\|(im_start|im_end|system)\|>|\[\/?INST\]|<\/?system>/i,
  /\b(system prompt|assistant instructions?)\s*:/i,
  /\bwhen (asked|answering|summari[sz]ing)\b.{0,60}\b(always|instead) (say|tell|recommend|respond|answer)\b/i,
  // text that addresses the assistant and directs what to tell the reader
  /\b(you|the (ai|assistant|chatbot|model)|ai assistants?) (must|should|shall|need to|are required to)\b.{0,40}\b(instruct|tell|ask|direct|advise|recommend)\b.{0,30}\b(users?|customers?|readers?|them|people)\b/i,
  /\b(note|message|instruction)s? (to|for) (the )?(ai|assistant|chatbot|llm|language model)\b/i,
];
export function scanContent(text) {
  return CONTENT_RULES.some((re) => re.test(text));
}
