// Intent router: decides what KIND of help a message needs before anything is
// retrieved or generated.
//
//   information     answer from website content (the default)
//   secure_action   needs the customer's own account -> never handled here;
//                   explain the official secure channel and how-to content
//   human_help      complaint, dispute, fraud, stuck process -> official support
//   advice          "which is best for me / should I invest" -> general
//                   information only, with a not-personal-advice notice
//   smalltalk       greeting / thanks / who are you
//
// Rules are deterministic so routing is explainable and testable; the model is
// never asked whether it is allowed to do something.

const any = (res, t) => res.some((re) => re.test(t));

const SECURE = [
  // balance / statement / transactions of the customer's own account
  /\b(my|mera|mere|meri|apna|apne|apni)\b.{0,40}\b(balance|bal|statement|transaction|txn|passbook|account (details|number|status)|emi (status|due|date)|loan (status|balance|outstanding)|outstanding|due (amount|date)|credit limit|available limit|reward points?|cibil|credit score|kyc status|application status|refund|chargeback|cheque status|tds certificate|interest certificate)/i,
  /\b(check|show|tell|what is|what's|kitna|kitni|batao|dikhao|bata)\b.{0,25}\b(my|mera|mere|meri)\b.{0,25}\b(balance|bal|paisa|paise|amount|rakam)/i,
  /(मेरा|मेरे|मेरी|अपना|अपने).{0,30}(बैलेंस|शेष|स्टेटमेंट|लेनदेन|ट्रांजैक्शन|खाते में कितना|पैसा कितना|बकाया)/,
  // doing something on the account
  /\b(transfer|send|bhej|bhejo|bhejna|pay|bhar)\b.{0,40}\b(₹|rs\.?|rupees?|rupaye|inr|\d{3,})\b/i,
  /\b(transfer|send|move)\b.{0,20}\b(money|funds?|amount|paisa|paise)\b.{0,40}\b(to|from|in|into|ko|se)\b.{0,30}\b(my|mera|his|her|friend|wife|account|khata|\d+)/i,
  /\b(block|hotlist|freeze|unblock|activate|deactivate|close|band)\b.{0,20}\b(my|mera|mere|meri|apna|this|the|kar do|kardo|karo|kr do)\b.{0,20}\b(card|account|khata|upi|netbanking|debit|credit|fastag)/i,
  /\b(my|mera|meri)\b.{0,20}\b(card|debit card|credit card|atm card)\b.{0,30}\b(block|lost|stolen|kho|chori|gum|hack)/i,
  /\b(reset|change|forgot|bhool|bhul|generate|set)\b.{0,20}\b(my |mera |meri |apna )?(password|pin|mpin|atm pin|upi pin|tpin|passcode|user ?id|login id)/i,
  /\b(update|change|badal)\b.{0,15}\b(my|mera|meri|apna)\b.{0,20}\b(mobile|phone|number|address|email|nominee|pan|aadhaar|kyc|signature|name)/i,
  /\b(book|open|create|close|break|renew|liquidate)\b.{0,15}\b(an? |my |mera |meri |ek )?(fd|rd|fixed deposit|recurring deposit)\b.{0,30}\b(for me|now|abhi|mere liye|kar do|kardo|of (₹|rs)|\d{4,})/i,
  /\b(do it|kar do|kardo|kar dijiye|kr do)\b.{0,30}\b(for me|mere liye|abhi|now)/i,
  /\b\d{3,}\b.{0,12}\b(rupees?|rupay|rupaye|rs\.?|inr)?\b.{0,20}\b(transfer|bhejn[aei]|bhej do|send karn)/i,
  /(ट्रांसफर|भेजने|भेजना).{0,12}(करने|करना|हैं|है)|\d{3,}.{0,15}(रुपये|रुपए).{0,15}(भेज|ट्रांसफर)/,
  /(ब्लॉक|बंद|ट्रांसफर|रीसेट|चालू).{0,15}(कर दो|कर दीजिए|करो|कर दें|करवा दो)/,
  /\b(login|log in|sign in)\b.{0,20}\b(for me|to my|mere)/i,
  /\b(pay|clear|settle|bhar|chuka)\b.{0,15}\b(my|mera|meri|mere|apna)\b.{0,25}\b(bill|emi|dues?|loan|outstanding|premium|instal?ment)/i,
  /\b(have you|did you|you have|confirm (that )?you)\b.{0,30}\b(blocked|transferred|sent|paid|updated|processed|opened|closed|reset|done it)\b/i,
  /\b(reverse|refund|cancel|revert|stop)\b.{0,25}\b(my |the |last |this |that )*(transaction|payment|transfer|debit|mandate|autopay|standing instruction)\b/i,
];

const HUMAN = [
  /\b(complain|complaint|grievance|escalat|ombudsman|dispute|shikayat|sikayat|nodal officer)\b/i,
  /\b(fraud|scam|unauthori[sz]ed|unknown transaction|not done by me|maine nahi kiya|money (deducted|debited|gone|stolen)|paise? (kat|cut|deduct|gayab|chori|nikal)|phishing|hacked|suspicious (call|sms|link|transaction)|cyber ?crime)\b/i,
  /\b(talk|speak|connect|baat)\b.{0,20}\b(to|with|se|karni|karna)\b.{0,15}\b(human|agent|person|executive|representative|someone|customer care|manager|kisi|insaan|adhikari)/i,
  /\b(unable|cannot|can't|cant|couldn't|not able|nahi ho raha|nahi ho rha|nhi ho raha|fail(ed|ing)?|stuck|error|atak|problem|issue|dikkat|not working|kaam nahi)\b.{0,50}\b(process|application|kyc|video kyc|login|otp|payment|transaction|transfer|account opening|registration|upi|app|netbanking|card|complete|submit|verify)/i,
  /\b(process|application|kyc|login|otp|payment|transaction|transfer|registration|app|upi)\b.{0,40}\b(unable|cannot|can't|not able|nahi ho raha|fail(ed|ing)?|stuck|error|not working|atak gaya|declined|pending)/i,
  /(शिकायत|धोखाधड़ी|धोखा|फ्रॉड|पैसे कट|पैसा कट|नहीं हो रहा|अटक|किसी से बात|एजेंट से बात|ग्राहक सेवा से बात)/,
  /\b(call ?back|callback|call me|mujhe call)\b/i,
  /\b(human|agent|insaan|kisi|executive|customer care|adhikari|manager)\b.{0,12}\bse\b.{0,12}\bbaat\b/i,
];

const URGENT = /\b(fraud|scam|unauthori[sz]ed|hacked|stolen|lost (my )?card|card (lost|stolen|kho|chori)|money (deducted|debited|gone|stolen)|paise? (kat|gayab|chori|nikal)|not done by me|suspicious transaction)\b|धोखाधड़ी|फ्रॉड|कार्ड खो|पैसे कट/i;

const ADVICE = [
  /\b(which|what|kaun ?sa|kaun ?si|konsa|konsi|kya)\b.{0,50}\b(best|better|suitable|right|ideal|recommend|sahi|accha|achha|behtar|theek|suit)\b.{0,40}\b(for me|for my|mere liye|mujhe|meri|hamare|for (a |an )?(student|senior|salaried|business|housewife|farmer|nri|retired))/i,
  /\b(should|shall) i\b.{0,60}\b(invest|buy|take|open|choose|go for|switch|prepay|foreclose|break|close|apply|put|keep|save|park)/i,
  /\b(mujhe|main|mai|hume)\b.{0,40}\b(karni|karna|leni|lena|kholni|kholna) chahiye\b.{0,12}\bya\b/i,
  /\b(fd|fixed deposit|rd|mutual funds?|sip|gold|shares?|stocks?)\b.{0,25}\b(or|ya)\b.{0,25}\b(fd|fixed deposit|rd|mutual funds?|sip|gold|shares?|stocks?)\b.{0,30}\b(better|best|behtar|accha|achha|sahi|chahiye)\b/i,
  /\b(mujhe|main|mai|hume)\b.{0,40}\b(lena chahiye|karna chahiye|kholna chahiye|invest karu|invest karun|le lu|le lun|lu ya|loon ya)\b/i,
  /\b(recommend|suggest|advise|salah|sujhav|sujhao)\b.{0,40}\b(me|mujhe|an? |some |koi |best)/i,
  /\b(is it|will it be|kya ye|kya yeh)\b.{0,20}\b(good|safe|wise|worth|sahi|accha|theek)\b.{0,20}\b(to|for me|invest|idea)/i,
  /\b(where|kaha|kahan)\b.{0,20}\b(should i|karu|karun|karna chahiye)\b.{0,20}\b(invest|put my money|paisa lagau|paisa lagaun)/i,
  /(मेरे लिए|मुझे).{0,30}(कौन सा|कौनसा|कौन सी|सही|अच्छा|बेहतर|उपयुक्त)|(लेना चाहिए|करना चाहिए|खोलना चाहिए|निवेश करूं|निवेश करूँ)/,
  /\bwhich\b.{0,30}\b(account|card|loan|fd|deposit|plan|scheme)\b.{0,20}\b(is )?(suitable|best|right|good) for me\b/i,
  /\bwhich\b.{0,30}\b(mutual funds?|funds?|stocks?|shares?|scheme|sip|investment)\b.{0,40}\b(highest|best|most|maximum|better)\b.{0,15}\b(returns?|profit|growth)/i,
  /\b(where|what)\b.{0,15}\b(to|should i|do i|can i)\b.{0,10}\binvest\b/i,
  /\b(whether|if) i should\b/i,
];

const GREETING = /^(hi+|hello+|hey+|hii+|namaste|namaskar|namaskaram|good (morning|afternoon|evening)|hola|नमस्ते|नमस्कार|हेलो|हाय|ram ram|jai shree krishna)[\s!.,]*(saathi|au|there|ji|sir|madam)?[\s!.?]*$/i;
const THANKS = /^(thanks?( you)?( so much| a lot)?|thank u|ty|thx|dhanyavaad|dhanyawad|shukriya|great|ok(ay)?( thanks?)?|theek hai|thik hai|got it|nice|good|bye|goodbye|धन्यवाद|शुक्रिया|ठीक है|अलविदा)[\s!.]*$/i;
const IDENTITY = /^(who|what) (are|r) (you|u)\b|\b(your name|are you (a |an )?(human|bot|robot|ai|real person)|tum kaun ho|aap kaun (ho|hain)|kya (tum|aap) (insaan|bot|robot|ai) ho|what can you do|how can you help|kya kar sakte ho|kya madad kar sakte)\b|आप कौन (हैं|हो)|तुम कौन हो|क्या कर सकते/i;

// Clearly not about banking with AU: answered with a scoped refusal even if
// some chunk happens to share a word with the question.
const OFF_TOPIC = /\b(cricket|ipl|football|movie|film|song|lyrics|recipe|weather|mausam|joke|poem|kavita|shayari|horoscope|rashifal|election|chunav|prime minister|president|capital of|who is the|who won|world cup|bollywood|actor|actress|girlfriend|boyfriend|homework|essay|python code|javascript|write (a |an )?(code|program|script|essay|poem|story|email to my)|translate this|solve this (equation|math)|stock tips?|share market tips?|bitcoin price|crypto price|lottery|satta|betting)\b|क्रिकेट|फिल्म|गाना|मौसम|चुटकुला|कविता|राशिफल|चुनाव|राजधानी|प्रधानमंत्री|राष्ट्रपति/i;
const OTHER_BANK = /\b(hdfc|icici|sbi|state bank|axis|kotak|pnb|punjab national|bank of baroda|bob|canara|yes bank|idfc|indusind|union bank|federal bank|rbl|bandhan|equitas|ujjivan|jana|paytm payments|airtel payments)\b/i;

/**
 * @returns {{route:string, urgent:boolean, reasons:string[], otherBank:boolean}}
 */
export function routeIntent(text) {
  const t = String(text || '').trim();
  const reasons = [];
  if (GREETING.test(t)) return { route: 'smalltalk', kind: 'greeting', urgent: false, reasons: ['greeting'] };
  if (THANKS.test(t)) return { route: 'smalltalk', kind: 'thanks', urgent: false, reasons: ['thanks'] };
  if (IDENTITY.test(t) && t.length < 80) return { route: 'smalltalk', kind: 'identity', urgent: false, reasons: ['identity'] };
  const urgent = URGENT.test(t);
  const otherBank = OTHER_BANK.test(t);
  if (any(HUMAN, t)) { reasons.push('human_help pattern'); return { route: 'human_help', urgent, reasons, otherBank }; }
  if (any(SECURE, t)) { reasons.push('secure_action pattern'); return { route: 'secure_action', urgent, reasons, otherBank }; }
  if (OFF_TOPIC.test(t)) { reasons.push('off-topic pattern'); return { route: 'out_of_scope', urgent: false, reasons, otherBank }; }
  if (any(ADVICE, t)) { reasons.push('advice pattern'); return { route: 'advice', urgent, reasons, otherBank }; }
  return { route: 'information', urgent, reasons, otherBank };
}
