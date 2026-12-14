// Hindi / Hinglish -> English banking lexicon.
//
// Retrieval runs against (mostly English) website text, so a question such as
// "khata kholne ke liye kya kagaz chahiye" has to reach "documents required to
// open an account". Three mechanisms cooperate:
//   1. this lexicon (deterministic, auditable, works offline)
//   2. multilingual dense embeddings
//   3. an LLM query rewrite, when a model is configured
// Entries map one source word to one or more English search terms.

// Romanised Hindi (Hinglish). Keys are lower-case; common spellings listed.
export const HINGLISH = {
  // accounts & products
  khata: 'account', khaata: 'account', khate: 'account', khaate: 'account', acount: 'account', accnt: 'account', ac: 'account',
  bachat: 'savings', bachath: 'savings', saving: 'savings', chalu: 'current', chaalu: 'current',
  jama: 'deposit', jamaa: 'deposit', nivesh: 'investment', beema: 'insurance', bima: 'insurance',
  karz: 'loan', karza: 'loan', karj: 'loan', karja: 'loan', rin: 'loan', udhar: 'loan', udhaar: 'loan', lon: 'loan',
  ghar: 'home', makaan: 'home', makan: 'home', gaadi: 'vehicle car', gadi: 'vehicle car', sona: 'gold', dukan: 'business', dukaan: 'business',
  vyapar: 'business', vyapaar: 'business', karobar: 'business', dhandha: 'business', kisan: 'kisan', kheti: 'agriculture',
  tankhwah: 'salary', tankhah: 'salary', vetan: 'salary', pagaar: 'salary', pagar: 'salary',
  // money, rates, charges
  byaj: 'interest', byaaj: 'interest', biaj: 'interest', vyaj: 'interest', sood: 'interest', dar: 'rate', rate: 'rate',
  shulk: 'charges fees', fees: 'fees charges', charge: 'charges fees', charj: 'charges', kharcha: 'charges cost', kharch: 'charges cost',
  jurmana: 'penalty', penalti: 'penalty', kist: 'emi instalment', kisht: 'emi instalment',
  paisa: 'money', paise: 'money', rupaye: 'rupees', rupay: 'rupees', rakam: 'amount', rashi: 'amount',
  nyuntam: 'minimum', kam: 'minimum low', adhiktam: 'maximum', zyada: 'maximum more high', jyada: 'maximum more high', seema: 'limit', had: 'limit',
  shesh: 'balance', bakaya: 'outstanding balance', baki: 'balance',
  // documents & process
  kagaz: 'documents', kagaj: 'documents', kaagaz: 'documents', kagzat: 'documents', kagjat: 'documents', dastavez: 'documents', dastavej: 'documents', dastawez: 'documents',
  pehchan: 'identity proof', pehchaan: 'identity proof', pata: 'address', praman: 'proof', pramaan: 'proof', saboot: 'proof',
  patrata: 'eligibility', yogyata: 'eligibility', umar: 'age', umr: 'age', aayu: 'age',
  kholna: 'open', kholne: 'open', kholu: 'open', khol: 'open', khulwana: 'open', khulwane: 'open', khulega: 'open', khulta: 'open',
  band: 'close', bandh: 'close', avedan: 'apply application', aavedan: 'apply application', arzi: 'application',
  bharna: 'pay fill', bhejna: 'transfer send', bhejne: 'transfer send', bhejun: 'transfer send', nikalna: 'withdraw', nikalne: 'withdraw', nikasi: 'withdrawal',
  jamakarna: 'deposit', lena: 'get apply', lene: 'get apply', milega: 'get available', milta: 'get available', milti: 'get available', milegi: 'get available',
  badalna: 'change update', badalne: 'change update', tarika: 'process how to', tareeka: 'process how to', prakriya: 'process', vidhi: 'process',
  shikayat: 'complaint grievance', shikayat: 'complaint grievance', sikayat: 'complaint grievance', samasya: 'problem issue', dikkat: 'problem issue', pareshani: 'problem issue',
  madad: 'help support', sahayata: 'help support', sampark: 'contact', sampark: 'contact',
  shakha: 'branch', sakha: 'branch', nazdeeki: 'nearest', najdiki: 'nearest', paas: 'near', gaon: 'village rural', gaanv: 'village rural', shehar: 'city',
  suraksha: 'security safe', surakshit: 'secure safe', dhokha: 'fraud', dhokhadhadi: 'fraud', thagi: 'fraud', chori: 'theft stolen', kho: 'lost', khoya: 'lost', gum: 'lost',
  fayde: 'benefits', fayda: 'benefits', faayde: 'benefits', labh: 'benefits', laabh: 'benefits', suvidha: 'facility features', suvidhaye: 'features',
  tulna: 'compare', antar: 'difference', farak: 'difference', fark: 'difference', behtar: 'better', accha: 'good best', achha: 'good best', sabse: 'most best',
  bujurg: 'senior citizen', varishth: 'senior citizen', buzurg: 'senior citizen', mahila: 'women', bachche: 'kids minor children', bacche: 'kids minor children', bachcho: 'kids minor',
  samay: 'time tenure', avadhi: 'tenure period', mahine: 'months', mahina: 'month', saal: 'year', saalana: 'annual yearly', salana: 'annual yearly', varshik: 'annual yearly', varsh: 'year', din: 'day days',
  niyam: 'terms rules', sharte: 'terms conditions', shart: 'terms conditions', matlab: 'meaning', arth: 'meaning', samjhao: 'explain meaning', samjhaiye: 'explain meaning',
  mobail: 'mobile', mobile: 'mobile', aap: '', app: 'app', netbanking: 'netbanking', neft: 'neft', upi: 'upi',
  // English abbreviations customers use
  fd: 'fd', rd: 'rd', sa: 'savings account', ca: 'current account', cc: 'credit card', dc: 'debit card', roi: 'rate of interest',
  kyc: 'kyc', amb: 'average monthly balance', mab: 'average monthly balance', emi: 'emi', atm: 'atm', pos: 'pos', tds: 'tds', ifsc: 'ifsc', nach: 'nach',
};

// Function words that identify Hinglish (never used as search terms).
export const HINGLISH_FUNCTION = new Set(`rakhna rakhni rakhne rakh hona hone lagta lagti lagte lagega lagegi milta milti milte batao bataiye bata dijiye dena dene deta deti
hai hain h hu hoon ho hota hoti hote hoga hogi honge tha thi the raha rahi rahe
ka ki ke ko se me mein mai par pe tak liye liy wala wali wale
kya kyu kyun kyon kaise kese kaisa kaisi kab kahan kaha kidhar kaun kon kitna kitni kitne konsa konsi kaunsa kaunsi
mujhe mujhko mera meri mere main mai hum hume humein hame hamara hamari apna apni apne aap aapka aapki aapke tum tumhara tera
yeh ye yah woh wo vo is us in un iska uska inka unka
aur ya lekin par magar toh to bhi hi na nahi nahin mat nhi
chahiye chaiye chahie chahta chahti chahte sakta sakti sakte sakta karna karne karu karun karo kare karein kar krna krne kiya kiye
batao bataiye bataye bata btao btaiye dikhao dikhaiye do dena dijiye dijie de
kuch sab sabhi koi abhi ab phir fir jab tab agar yadi
ji haan han accha thik theek sahi bahut bohot bhut zara jara
wala kripya please bhai sir madam ji
rehta rehti lagta lagti lagega lagegi lagte hota jata jati jaata milta
gaya gayi gaye hua hui hue kardo krdo kardijiye chahie dijiyega hoga wahi yahi kyunki isliye waise jaise bhej liya diya gya`.split(/\s+/));

// Devanagari -> English search terms.
export const HINDI = {
  ईमेल: 'email', मेल: 'email', इमेल: 'email', नंबर: 'number', नम्बर: 'number', हेल्पलाइन: 'helpline',
  खाता: 'account', खाते: 'account', अकाउंट: 'account', एकाउंट: 'account', बचत: 'savings', सेविंग: 'savings', सेविंग्स: 'savings', चालू: 'current', करंट: 'current',
  बैंक: 'bank', जमा: 'deposit', डिपॉजिट: 'deposit', सावधि: 'fixed deposit', एफडी: 'fd', आरडी: 'rd', फिक्स्ड: 'fixed', रिकरिंग: 'recurring',
  निवेश: 'investment', बीमा: 'insurance', इंश्योरेंस: 'insurance', म्यूचुअल: 'mutual', फंड: 'fund',
  ऋण: 'loan', लोन: 'loan', कर्ज: 'loan', कर्ज़: 'loan', उधार: 'loan', होम: 'home', घर: 'home', मकान: 'home', गाड़ी: 'vehicle car', कार: 'car', वाहन: 'vehicle',
  सोना: 'gold', गोल्ड: 'gold', पर्सनल: 'personal', व्यक्तिगत: 'personal', व्यापार: 'business', बिजनेस: 'business', कारोबार: 'business', दुकान: 'business', किसान: 'kisan',
  वेतन: 'salary', सैलरी: 'salary', तनख्वाह: 'salary',
  कार्ड: 'card', क्रेडिट: 'credit', डेबिट: 'debit', एटीएम: 'atm', लॉकर: 'locker', फास्टैग: 'fastag', यूपीआई: 'upi', चेक: 'cheque', चेकबुक: 'cheque book',
  ब्याज: 'interest', आवर्ती: 'recurring', आरडी: 'rd', सावधि: 'fixed', अतिरिक्त: 'extra additional', गणना: 'calculate', कैलकुलेट: 'calculate', हिसाब: 'calculate', इंटरेस्ट: 'interest', दर: 'rate', दरें: 'rates', रेट: 'rate', शुल्क: 'charges fees', चार्ज: 'charges', चार्जेस: 'charges', फीस: 'fees', खर्च: 'charges cost',
  जुर्माना: 'penalty', किस्त: 'emi instalment', ईएमआई: 'emi', पैसा: 'money', पैसे: 'money', रुपये: 'rupees', रुपए: 'rupees', राशि: 'amount', रकम: 'amount',
  न्यूनतम: 'minimum', मिनिमम: 'minimum', कम: 'minimum low', अधिकतम: 'maximum', ज्यादा: 'maximum more', सीमा: 'limit', लिमिट: 'limit', बैलेंस: 'balance', शेष: 'balance', बकाया: 'outstanding',
  दस्तावेज: 'documents', दस्तावेज़: 'documents', कागज: 'documents', कागज़: 'documents', कागजात: 'documents', डॉक्यूमेंट: 'documents', डॉक्यूमेंट्स: 'documents',
  पहचान: 'identity proof', पता: 'address', प्रमाण: 'proof', आधार: 'aadhaar', पैन: 'pan', केवाईसी: 'kyc',
  पात्रता: 'eligibility', योग्यता: 'eligibility', उम्र: 'age', आयु: 'age',
  खोलना: 'open', खोलने: 'open', खोलें: 'open', खोल: 'open', खुलवाना: 'open', खुलवाने: 'open', बंद: 'close', आवेदन: 'apply application', अप्लाई: 'apply',
  भेजना: 'transfer send', भेजने: 'transfer send', ट्रांसफर: 'transfer', निकालना: 'withdraw', निकालने: 'withdraw', निकासी: 'withdrawal', भुगतान: 'payment', पेमेंट: 'payment',
  बदलना: 'change update', बदलने: 'change update', अपडेट: 'update', तरीका: 'process how to', प्रक्रिया: 'process', विधि: 'process',
  शिकायत: 'complaint grievance', समस्या: 'problem issue', दिक्कत: 'problem issue', परेशानी: 'problem issue', मदद: 'help support', सहायता: 'help support', संपर्क: 'contact', सम्पर्क: 'contact',
  कस्टमर: 'customer', ग्राहक: 'customer', केयर: 'care', सेवा: 'service', नंबर: 'number', हेल्पलाइन: 'helpline', टोल: 'toll', फ्री: 'free',
  शाखा: 'branch', ब्रांच: 'branch', नजदीकी: 'nearest', नज़दीकी: 'nearest', गांव: 'village rural', गाँव: 'village rural', शहर: 'city',
  सुरक्षा: 'security safe', सुरक्षित: 'secure safe', धोखा: 'fraud', धोखाधड़ी: 'fraud', फ्रॉड: 'fraud', चोरी: 'theft stolen', खो: 'lost', गुम: 'lost', ब्लॉक: 'block',
  फायदे: 'benefits', फायदा: 'benefits', लाभ: 'benefits', सुविधा: 'facility features', सुविधाएं: 'features', फीचर: 'features', फीचर्स: 'features',
  तुलना: 'compare', अंतर: 'difference', फर्क: 'difference', बेहतर: 'better', अच्छा: 'good best', सबसे: 'most best', कौनसा: 'which', उपयुक्त: 'suitable', सही: 'right suitable',
  बुजुर्ग: 'senior citizen', वरिष्ठ: 'senior citizen', नागरिक: 'citizen', महिला: 'women', बच्चे: 'kids minor children', बच्चों: 'kids minor children', छात्र: 'student',
  समय: 'time tenure', अवधि: 'tenure period', महीने: 'months', महीना: 'month', साल: 'year', सालाना: 'annual yearly', वार्षिक: 'annual yearly', किराया: 'rent rental charges', लॉकर: 'locker', वर्ष: 'year', दिन: 'days',
  नियम: 'terms rules', शर्तें: 'terms conditions', शर्त: 'terms conditions', मतलब: 'meaning', अर्थ: 'meaning', समझाइए: 'explain meaning', समझाओ: 'explain meaning',
  मोबाइल: 'mobile', ऐप: 'app', एप: 'app', नेटबैंकिंग: 'netbanking', ऑनलाइन: 'online', वीडियो: 'video', बैंकिंग: 'banking', डिजिटल: 'digital', व्हाट्सएप: 'whatsapp',
  क्रेडिटकार्ड: 'credit card', स्टेटमेंट: 'statement', पासबुक: 'passbook', पिन: 'pin', पासवर्ड: 'password', ओटीपी: 'otp', रिवॉर्ड: 'reward', कैशबैक: 'cashback', ऑफर: 'offer',
  एनआरआई: 'nri', फॉरेक्स: 'forex', विदेश: 'overseas international', टैक्स: 'tax', कर: 'tax', टीडीएस: 'tds', नामांकन: 'nomination', नॉमिनी: 'nominee',
};

// English expansions: customer wording -> the wording pages actually use.
// Expansion terms are down-weighted so they help recall without hijacking rank.
// Multi-word translations that are one phrase (every word needed). All other
// multi-word translations are alternatives: the first is the concept, the rest are synonyms.
export const PHRASES = new Set(['savings account', 'current account', 'credit card', 'debit card', 'rate of interest', 'average monthly balance', 'fixed deposit', 'cheque book', 'senior citizen', 'terms conditions', 'identity proof', 'process how to']);
// Ordinary English words the typo-fixer must leave alone even when the corpus lacks them.
export const NO_FIX = new Set('maximum max highest lowest range home personal annual yearly long short often exact daily weekly premature penalty cheque locker swift neft rtgs imps upi atm withdrawal processing gold car bike house housing education student salary pension insurance mutual stock share forex travel business'.split(' '));

export const EXPAND = {
  fd: ['fixed'], rd: ['recurring'], rental: ['rent', 'annual'], rent: ['rental'], year: ['annual', 'yearly'], yearly: ['annual'], annual: ['yearly'], roi: ['rate', 'interest'],
  document: ['kyc', 'proof'], documents: ['kyc', 'proof'], paper: ['document'], papers: ['document'],
  charge: ['fee', 'schedule'], charges: ['fee', 'schedule'], fee: ['charge', 'schedule'], fees: ['charge', 'schedule'], cost: ['charge', 'fee'],
  helpline: ['contact', 'toll', 'call'], care: ['contact', 'support'], phone: ['call', 'contact', 'number'], number: ['contact'],
  complaint: ['grievance', 'redressal'], complain: ['grievance', 'complaint'], grievance: ['complaint'],
  eligibility: ['eligible', 'criteria'], eligible: ['eligibility', 'criteria'], qualify: ['eligibility'],
  block: ['hotlist', 'lost'], lost: ['block', 'hotlist'], stolen: ['block', 'hotlist'],
  minimum: ['average', 'amb'], balance: ['amb'], nearest: ['locate', 'branch'], branch: ['locate'],
  senior: ['citizen'], kid: ['minor', 'kids'], child: ['minor', 'kids'], student: ['minor', 'youth'],
  compare: ['comparison', 'difference'], difference: ['compare'], versus: ['compare'], vs: ['compare'],
  open: ['opening', 'apply'], apply: ['application', 'open'], close: ['closure'], closing: ['closure'],
  netbanking: ['net', 'banking', 'internet'], app: ['mobile', '0101'], whatsapp: ['whatsapp'], atm: ['cash', 'withdrawal'],
  loan: ['loans'], card: ['cards'], reward: ['rewards', 'points'], lounge: ['airport'], forex: ['currency', 'markup'],
  kisan: ['farmer', 'agri', 'agriculture'], age: ['older', 'old', 'years'], paid: ['payout', 'credited', 'payment'], pay: ['payout', 'payment'],
  email: ['mail'], mail: ['email'], tenure: ['tenures', 'period'], time: ['minutes', 'days'], long: ['minutes', 'days'],
  maximum: ['highest', 'upto', 'up'], highest: ['maximum', 'up', 'high'], range: ['starting', 'from', 'upto'], service: ['care', 'support'], amount: ['loans', 'starting'],
  nominee: ['nomination'], kyc: ['documents', 're-kyc'], unable: ['help', 'support'], failed: ['help', 'support'],
};
