/* AU Saathi embeddable widget.
 *
 *   <script src="https://HOST/widget/v1/saathi.js" data-lang="auto" data-position="bottom-right" defer></script>
 *
 * - Shadow DOM: host-page CSS cannot leak in, widget CSS cannot leak out.
 * - No dependencies, no fonts, no images. Nothing runs until the browser is idle,
 *   and the panel is only built the first time it is opened.
 * - All answer text is inserted with textContent / DOM nodes, never innerHTML.
 */
(() => {
  if (window.AUSaathi) return;
  const script = document.currentScript;
  const ds = (script && script.dataset) || {};
  const API = (ds.api || (script && script.src ? new URL(script.src).origin : location.origin)).replace(/\/$/, '');

  const UI = {
    en: { open: 'Ask AU Saathi', title: 'AU Saathi', ai: 'AI assistant. General information from au.bank.in, not advice.', placeholder: 'Ask about accounts, rates, charges…', send: 'Send', mic: 'Speak your question', micStop: 'Stop listening', listening: 'Listening…', close: 'Close', sources: 'Sources', updated: 'updated', checked: 'checked', related: 'Closest pages', helpful: 'Helpful', notHelpful: 'Not helpful', thanks: 'Thanks for the feedback.', listen: 'Read aloud', stop: 'Stop', welcome: 'Namaste! Ask me anything about AU Bank.', welcomeSub: 'I answer only from au.bank.in and show the source every time.', start: 'Start with a topic', try: 'Or try a question', language: 'Language', auto: 'Auto', newChat: 'New chat', offline: "I couldn't reach the assistant. Check your connection and try again.", busy: 'Lots of people are asking right now. Please try again in a few seconds.', disabled: 'The assistant is unavailable right now.', goSupport: 'Go to AU Bank support', never: 'Never share OTP, PIN, CVV or passwords here.', thinking: 'Searching au.bank.in', noVoice: 'Voice input is not supported in this browser.', search: 'Ask a question, e.g. “FD rates for senior citizens”', ask: 'Ask', open1: 'Opens in a new tab' },
    hi: { open: 'AU साथी से पूछें', title: 'AU साथी', ai: 'AI सहायक। au.bank.in की सामान्य जानकारी, सलाह नहीं।', placeholder: 'खाते, ब्याज दर, शुल्क के बारे में पूछें…', send: 'भेजें', mic: 'बोलकर पूछें', micStop: 'सुनना बंद करें', listening: 'सुन रहा हूँ…', close: 'बंद करें', sources: 'स्रोत', updated: 'अपडेट', checked: 'जाँचा गया', related: 'सबसे नज़दीकी पेज', helpful: 'मददगार', notHelpful: 'मददगार नहीं', thanks: 'आपकी राय के लिए धन्यवाद।', listen: 'सुनें', stop: 'रोकें', welcome: 'नमस्ते! AU बैंक के बारे में कुछ भी पूछें।', welcomeSub: 'मैं केवल au.bank.in से जवाब देता हूँ और हर बार स्रोत दिखाता हूँ।', start: 'किसी विषय से शुरू करें', try: 'या कोई सवाल आज़माएँ', language: 'भाषा', auto: 'ऑटो', newChat: 'नई बातचीत', offline: 'सहायक से संपर्क नहीं हो पाया। कनेक्शन जाँचकर फिर कोशिश करें।', busy: 'अभी बहुत लोग पूछ रहे हैं। कुछ सेकंड में फिर कोशिश करें।', disabled: 'सहायक अभी उपलब्ध नहीं है।', goSupport: 'AU बैंक सहायता पर जाएँ', never: 'यहाँ OTP, PIN, CVV या पासवर्ड कभी साझा न करें।', thinking: 'au.bank.in में खोज रहा हूँ', noVoice: 'इस ब्राउज़र में आवाज़ से पूछना उपलब्ध नहीं है।', search: 'सवाल पूछें, जैसे “वरिष्ठ नागरिकों के लिए एफडी दर”', ask: 'पूछें', open1: 'नए टैब में खुलेगा' },
    hinglish: { open: 'AU Saathi se poochein', title: 'AU Saathi', ai: 'AI assistant. au.bank.in ki general jaankari, advice nahi.', placeholder: 'Account, rates, charges ke baare me poochein…', send: 'Bhejein', mic: 'Bolkar poochein', micStop: 'Sunna band karein', listening: 'Sun raha hoon…', close: 'Band karein', sources: 'Sources', updated: 'updated', checked: 'checked', related: 'Sabse closest pages', helpful: 'Helpful', notHelpful: 'Helpful nahi', thanks: 'Feedback ke liye thanks.', listen: 'Sunein', stop: 'Rokein', welcome: 'Namaste! AU Bank ke baare me kuch bhi poochein.', welcomeSub: 'Main sirf au.bank.in se jawab deta hoon aur har baar source dikhata hoon.', start: 'Kisi topic se shuru karein', try: 'Ya koi sawaal try karein', language: 'Bhasha', auto: 'Auto', newChat: 'Nayi chat', offline: 'Assistant se connect nahi ho paya. Connection check karke phir try karein.', busy: 'Abhi bahut log pooch rahe hain. Kuch seconds me phir try karein.', disabled: 'Assistant abhi available nahi hai.', goSupport: 'AU Bank support par jaayein', never: 'Yahan OTP, PIN, CVV ya password kabhi share na karein.', thinking: 'au.bank.in me search kar raha hoon', noVoice: 'Is browser me voice input available nahi hai.', search: 'Sawaal poochein, jaise “senior citizen FD rate”', ask: 'Poochein', open1: 'Naye tab me khulega' },
  };

  const ICON = {
    chat: 'M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.4 3.5a.6.6 0 0 1-1-.5V16A2.5 2.5 0 0 1 4 13.5z',
    close: 'M6 6l12 12M18 6L6 18', send: 'M4 12l16-8-6 16-3-7z', mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
    up: 'M7 11v9H4v-9zM7 11l4-8a2 2 0 0 1 2 2v4h5a2 2 0 0 1 2 2.3l-1 6A2 2 0 0 1 17 20H7', speaker: 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
    link: 'M14 5h5v5M19 5l-8 8M11 7H6a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-5', phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z',
    account: 'M4 10l8-5 8 5M6 10v8M10 10v8M14 10v8M18 10v8M4 19h16', percent: 'M6 18L18 6M8 8.5a1.5 1.5 0 1 0 0-.01M16 16.5a1.5 1.5 0 1 0 0-.01', card: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18M7 15h4', help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01',
    plus: 'M12 5v14M5 12h14', shield: 'M12 3l7 3v5c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6z',
  };
  const svg = (name, size = 20) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ICON[name]); s.appendChild(p);
    return s;
  };
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null) n.append(k);
    return n;
  };

  const CSS = `
:host{all:initial;--p:#6A2C91;--a:#F58220;--ink:#1F1430;--mut:#5F5670;--line:#E4DCEE;--wash:#F6F1FB;--ok:#1B7A4B;--warn:#8A5A00;--warnbg:#FFF6DF;--bg:#fff;
  font-family:Mukta,"Noto Sans","Noto Sans Devanagari","Nirmala UI","Segoe UI",system-ui,-apple-system,sans-serif;font-size:15px;line-height:1.5;color:var(--ink)}
*{box-sizing:border-box}
button{font:inherit;color:inherit;cursor:pointer;border:0;background:none;padding:0}
button:focus-visible,a:focus-visible,textarea:focus-visible,select:focus-visible{outline:3px solid var(--a);outline-offset:2px}
.launch{position:fixed;bottom:20px;z-index:2147483000;display:flex;align-items:center;gap:10px;height:56px;padding:0 20px 0 16px;border-radius:28px 28px 6px 28px;background:var(--p);color:#fff;font-weight:600;font-size:16px;box-shadow:0 6px 0 rgba(31,20,48,.18),0 14px 30px rgba(91,42,134,.35);transition:transform .15s}
.launch:hover{transform:translateY(-2px)} .launch.left{left:20px;border-radius:28px 28px 28px 6px} .launch.right{right:20px}
.launch .dot{width:9px;height:9px;border-radius:50%;background:var(--a);box-shadow:0 0 0 3px rgba(242,107,29,.3)}
.panel{position:fixed;bottom:20px;z-index:2147483001;width:400px;max-width:calc(100vw - 24px);height:min(680px,calc(100vh - 40px));display:flex;flex-direction:column;background:var(--bg);border-radius:20px;overflow:hidden;box-shadow:0 24px 70px rgba(31,20,48,.32),0 0 0 1px rgba(31,20,48,.08);opacity:0;transform:translateY(14px) scale(.98);transition:opacity .18s,transform .18s}
.panel.right{right:20px}.panel.left{left:20px}.panel.on{opacity:1;transform:none}
.hd{background:var(--p);color:#fff;padding:14px 12px 12px 16px;display:flex;align-items:center;gap:10px;flex:none}
.mark{width:36px;height:36px;border-radius:10px 10px 3px 10px;background:#fff;color:var(--p);display:grid;place-items:center;font-weight:800;font-size:14px;letter-spacing:-.02em;flex:none}
.hd h2{margin:0;font-size:17px;font-weight:700;line-height:1.2}.hd p{margin:1px 0 0;font-size:12px;opacity:.86;line-height:1.3}
.hd .sp{flex:1;min-width:0}
.ib{width:40px;height:40px;border-radius:10px;display:grid;place-items:center;flex:none}.hd .ib:hover{background:rgba(255,255,255,.16)}
.lang{appearance:none;background:rgba(255,255,255,.16);color:#fff;border:0;border-radius:8px;height:32px;padding:0 8px;font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.lang option{color:#1F1430}
.log{flex:1;overflow-y:auto;padding:16px 14px 8px;background:linear-gradient(var(--wash),#fff 120px);scroll-behavior:smooth;overscroll-behavior:contain}
.wel h3{margin:4px 2px 2px;font-size:20px;line-height:1.25;font-weight:700}.wel>p{margin:0 2px 14px;color:var(--mut)}
.lbl{font-size:13px;font-weight:600;color:var(--mut);margin:14px 2px 8px}
.jr{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.jr button{display:flex;align-items:center;gap:10px;min-height:52px;padding:8px 12px;border-radius:12px;background:#fff;border:1.5px solid var(--line);text-align:left;font-weight:600;line-height:1.25}
.jr button:hover,.jr button[aria-expanded=true]{border-color:var(--p);background:var(--wash)}.jr svg{color:var(--p);flex:none}
.qs{display:flex;flex-direction:column;gap:6px}
.q{display:block;width:100%;text-align:left;padding:10px 12px;border-radius:10px;background:#fff;border:1px solid var(--line);min-height:44px;line-height:1.35}
.q:hover{border-color:var(--p);background:var(--wash)}
.msg{margin:0 0 14px;display:flex;flex-direction:column}
.u{align-items:flex-end}.u .b{background:var(--p);color:#fff;border-radius:16px 16px 4px 16px;padding:9px 13px;max-width:86%;white-space:pre-wrap;word-break:break-word}
.s .b{background:#fff;border:1px solid var(--line);border-radius:4px 16px 16px 16px;padding:11px 13px;max-width:100%;word-break:break-word}
.b p{margin:0 0 8px}.b p:last-child,.b ul:last-child{margin-bottom:0}.b ul{margin:0 0 8px;padding-left:19px}.b li{margin:3px 0}
.c{display:inline-grid;place-items:center;min-width:19px;height:19px;padding:0 4px;margin:0 1px 0 3px;border-radius:6px;background:var(--wash);color:var(--p);font-size:11.5px;font-weight:700;vertical-align:2px;border:1px solid var(--line)}
.c:hover{background:var(--p);color:#fff}
.dots{display:inline-flex;gap:4px;align-items:center;color:var(--mut);font-size:13.5px}.dots i{width:6px;height:6px;border-radius:50%;background:var(--p);opacity:.3;animation:bl 1.2s infinite}.dots i:nth-child(2){animation-delay:.2s}.dots i:nth-child(3){animation-delay:.4s;margin-right:6px}
@keyframes bl{40%{opacity:1}}
.nt{margin-top:8px;padding:8px 11px;border-radius:10px;font-size:13.5px;line-height:1.4;background:var(--wash);color:var(--ink);border-left:3px solid var(--p)}
.nt.w{background:var(--warnbg);border-color:#D9A100;color:#4d3800}
/* source slips: the answer's receipt */
.src{margin-top:10px}.src h4{margin:0 0 6px 2px;font-size:13px;font-weight:600;color:var(--mut);display:flex;align-items:center;gap:6px}.src h4 svg{color:var(--ok)}
.slip{display:flex;gap:0;text-decoration:none;color:inherit;background:#fff;border:1px solid var(--line);border-radius:10px;margin-bottom:6px;overflow:hidden;min-height:52px}
.slip:hover{border-color:var(--p);box-shadow:0 2px 0 var(--line)}.slip.hl{border-color:var(--a);box-shadow:0 0 0 2px rgba(242,107,29,.25)}
.slip .n{flex:none;width:34px;display:grid;place-items:center;font-weight:800;color:var(--p);background:var(--wash);border-right:2px dotted #CDBFE0;font-size:14px}
.slip .t{padding:7px 10px;min-width:0;flex:1}.slip b{display:block;font-size:14px;font-weight:600;line-height:1.3;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.slip span{display:block;font-size:12px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.slip .go{flex:none;display:grid;place-items:center;width:34px;color:var(--mut)}
.act{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.act a{display:inline-flex;align-items:center;gap:7px;min-height:44px;padding:6px 13px;border-radius:22px;background:var(--p);color:#fff;text-decoration:none;font-weight:600;font-size:14px;line-height:1.2}
.act a.alt{background:#fff;color:var(--p);border:1.5px solid var(--p)}.act a small{display:block;font-weight:500;opacity:.9;font-size:12px}
.fu{display:flex;flex-direction:column;gap:6px;margin-top:10px}
.tools{display:flex;align-items:center;gap:2px;margin-top:6px;color:var(--mut)}.tools .ib{width:36px;height:36px}.tools .ib:hover{background:var(--wash);color:var(--p)}.tools .ib[aria-pressed=true]{color:var(--p);background:var(--wash)}.tools span{font-size:12.5px;margin-left:6px}
.ft{flex:none;border-top:1px solid var(--line);background:#fff;padding:10px 12px 8px}
.row{display:flex;align-items:flex-end;gap:6px;border:1.5px solid var(--line);border-radius:14px;padding:4px 4px 4px 12px;background:#fff}.row:focus-within{border-color:var(--p)}
textarea{flex:1;border:0;outline:0;resize:none;font:inherit;color:inherit;background:none;padding:9px 0;max-height:110px;min-height:40px;line-height:1.4}
.row .ib{color:var(--p)}.row .ib:hover{background:var(--wash)}.row .snd{background:var(--p);color:#fff}.row .snd:hover{background:#49206d}.row .snd:disabled{opacity:.4;cursor:default}
.row .rec{background:#C62828;color:#fff;animation:pu 1.4s infinite}@keyframes pu{50%{box-shadow:0 0 0 6px rgba(198,40,40,.2)}}
.fine{margin:7px 2px 0;font-size:11.5px;color:var(--mut);display:flex;gap:5px;align-items:flex-start;line-height:1.35}.fine svg{flex:none;margin-top:1px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (max-width:480px){.panel{inset:0;width:100%;max-width:none;height:100%;border-radius:0;bottom:0}.panel.right,.panel.left{right:0;left:0}.launch{bottom:14px}.launch.right{right:14px}.launch.left{left:14px}.launch span.tx{display:none}.launch{padding:0;width:56px;justify-content:center}.launch .dot{display:none}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
@media (forced-colors:active){.launch,.snd,.act a{border:1px solid ButtonText}}
`;

  const state = { cfg: null, lang: ds.lang || 'auto', uiLang: 'en', open: false, busy: false, sessionId: null, built: false, lastFocus: null, viaVoice: false, speaking: null };
  try { state.sessionId = sessionStorage.getItem('au-saathi-sid'); } catch { /* storage blocked */ }
  const browserLang = () => (/^hi\b/i.test(navigator.language || '') ? 'hi' : 'en');
  const tr = (k) => (UI[state.uiLang] || UI.en)[k] || UI.en[k];
  const listeners = {};
  const emit = (ev, data) => (listeners[ev] || []).forEach((f) => { try { f(data); } catch { /* host callback */ } });

  const host = el('au-saathi-root');
  const root = host.attachShadow({ mode: 'open' });
  root.append(el('style', { text: CSS }));
  let launch; let panel; let log; let input; let sendBtn; let micBtn; let live; let langSel;

  function applyTheme() {
    const w = (state.cfg && state.cfg.widget) || {};
    const ok = (c) => /^#[0-9a-f]{6}$/i.test(c || '');
    const p = ds.primary || w.primaryColor; const a = ds.accent || w.accentColor;
    if (ok(p)) host.style.setProperty('--p', p);
    if (ok(a)) host.style.setProperty('--a', a);
  }
  const side = () => ((ds.position || (state.cfg && state.cfg.widget.position) || 'bottom-right').includes('left') ? 'left' : 'right');

  function mountLauncher() {
    state.uiLang = state.lang === 'auto' ? browserLang() : state.lang;
    launch = el('button', { class: `launch ${side()}`, type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => toggle(true) }, svg('chat', 24), el('span', { class: 'tx', text: tr('open') }), el('span', { class: 'dot' }));
    launch.setAttribute('aria-label', tr('open'));
    if (ds.launcher !== 'hidden') root.append(launch);
    document.body.append(host);
  }

  function build() {
    state.built = true;
    const w = state.cfg.widget;
    langSel = el('select', { class: 'lang', 'aria-label': tr('language'), onchange: (e) => setLang(e.target.value) },
      el('option', { value: 'auto', text: tr('auto') }), ...w.languages.map((l) => el('option', { value: l, text: { en: 'English', hi: 'हिंदी', hinglish: 'Hinglish' }[l] || l })));
    langSel.value = state.lang;
    const head = el('div', { class: 'hd' }, el('div', { class: 'mark', text: 'AU', 'aria-hidden': 'true' }),
      el('div', { class: 'sp' }, el('h2', { id: 'sa-t', text: w.brandName || tr('title') }), el('p', { text: (w.tagline && w.tagline[state.uiLang]) || '' })),
      langSel,
      el('button', { class: 'ib', type: 'button', 'aria-label': tr('newChat'), title: tr('newChat'), onclick: reset }, svg('plus')),
      el('button', { class: 'ib', type: 'button', 'aria-label': tr('close'), title: tr('close'), onclick: () => toggle(false) }, svg('close')));
    log = el('div', { class: 'log', role: 'log', 'aria-live': 'off', 'aria-label': w.brandName, tabindex: '0' });
    live = el('div', { class: 'sr', role: 'status', 'aria-live': 'polite' });
    input = el('textarea', { rows: '1', placeholder: tr('placeholder'), 'aria-label': tr('placeholder'), maxlength: '600', enterkeyhint: 'send', oninput: grow, onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } } });
    micBtn = el('button', { class: 'ib', type: 'button', 'aria-label': tr('mic'), title: tr('mic'), 'aria-pressed': 'false', onclick: voice }, svg('mic'));
    sendBtn = el('button', { class: 'ib snd', type: 'button', 'aria-label': tr('send'), title: tr('send'), onclick: submit }, svg('send'));
    const hasVoice = w.voiceInput && (window.SpeechRecognition || window.webkitSpeechRecognition);
    const foot = el('div', { class: 'ft' }, el('div', { class: 'row' }, input, hasVoice ? micBtn : null, sendBtn),
      el('p', { class: 'fine' }, svg('shield', 13), el('span', { text: `${tr('ai')} ${tr('never')}` })));
    panel = el('div', { class: `panel ${side()}`, role: 'dialog', 'aria-labelledby': 'sa-t', 'aria-modal': 'false', hidden: true, onkeydown: trap }, head, log, live, foot);
    root.append(panel);
    welcome();
  }

  function welcome() {
    log.textContent = '';
    const w = state.cfg.widget; const L = state.uiLang;
    const box = el('div', { class: 'wel' }, el('h3', { text: tr('welcome') }), el('p', { text: tr('welcomeSub') }));
    const qwrap = el('div', { class: 'qs', id: 'sa-q' });
    const showQs = (list) => { qwrap.textContent = ''; list.forEach((q) => qwrap.append(el('button', { class: 'q', type: 'button', text: q, onclick: () => ask(q) }))); };
    if (w.journeys && w.journeys.length) {
      box.append(el('p', { class: 'lbl', text: tr('start') }));
      const grid = el('div', { class: 'jr' });
      w.journeys.forEach((j) => {
        const b = el('button', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'sa-q', onclick: () => { grid.querySelectorAll('button').forEach((x) => x.setAttribute('aria-expanded', 'false')); b.setAttribute('aria-expanded', 'true'); showQs(j.questions[L] || j.questions.en); lbl.textContent = j.title[L] || j.title.en; } },
          svg(ICON[j.icon] ? j.icon : 'help', 22), el('span', { text: j.title[L] || j.title.en }));
        grid.append(b);
      });
      box.append(grid);
    }
    const lbl = el('p', { class: 'lbl', text: tr('try') });
    box.append(lbl, qwrap);
    showQs(w.suggested[L] || w.suggested.en);
    log.append(box);
  }

  function setLang(v) {
    state.lang = v; state.uiLang = v === 'auto' ? browserLang() : v;
    const had = log.querySelector('.msg');
    if (!had) { panel.remove(); state.built = false; build(); panel.hidden = false; requestAnimationFrame(() => panel.classList.add('on')); langSel.focus(); }
    else { input.placeholder = tr('placeholder'); }
    launch.querySelector('.tx').textContent = tr('open');
  }
  function reset() { state.sessionId = null; try { sessionStorage.removeItem('au-saathi-sid'); } catch { /* */ } stopSpeak(); welcome(); input.focus(); }
  function grow() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 110) + 'px'; }
  function trap(e) {
    if (e.key === 'Escape') { toggle(false); return; }
    if (e.key !== 'Tab') return;
    const f = [...panel.querySelectorAll('button:not([disabled]),a[href],textarea,select,[tabindex="0"]')].filter((n) => n.offsetParent !== null);
    if (!f.length) return;
    const first = f[0]; const last = f[f.length - 1]; const cur = root.activeElement;
    if (e.shiftKey && cur === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus(); }
  }

  async function ensureConfig() {
    if (state.cfg) return state.cfg;
    try {
      const r = await fetch(`${API}/v1/widget/config`);
      state.cfg = await r.json();
    } catch { state.cfg = { enabled: false, widget: { brandName: 'AU Saathi', languages: ['en', 'hi'], suggested: { en: [] }, journeys: [], tagline: {} }, channels: {}, fallbackUrl: 'https://www.au.bank.in/support/contact-us', offline: true }; }
    applyTheme();
    return state.cfg;
  }

  async function toggle(open) {
    if (open === state.open) return;
    if (open) {
      await ensureConfig();
      if (!state.built) build();
      state.lastFocus = document.activeElement;
      panel.hidden = false; requestAnimationFrame(() => panel.classList.add('on'));
      launch.setAttribute('aria-expanded', 'true'); launch.style.display = 'none';
      state.open = true; emit('open');
      if (!state.cfg.enabled) disabledNote(); else setTimeout(() => input.focus(), 60);
    } else {
      stopSpeak(); panel.classList.remove('on'); setTimeout(() => { panel.hidden = true; }, 180);
      launch.style.display = ''; launch.setAttribute('aria-expanded', 'false'); state.open = false; emit('close');
      (ds.launcher !== 'hidden' ? launch : state.lastFocus)?.focus?.();
    }
  }
  function disabledNote() {
    log.textContent = '';
    log.append(el('div', { class: 'msg s' }, el('div', { class: 'b' }, el('p', { text: state.cfg.offline ? tr('offline') : tr('disabled') }),
      el('div', { class: 'act' }, el('a', { href: state.cfg.fallbackUrl, target: '_blank', rel: 'noopener', text: tr('goSupport') })))));
    input.disabled = true; sendBtn.disabled = true;
  }

  // ---- rendering -------------------------------------------------------------
  function renderText(target, text, onCite) {
    target.textContent = '';
    let ul = null;
    const inline = (parent, s) => {
      s.split(/(\*\*[^*]+\*\*|\[\d{1,2}\])/g).forEach((part) => {
        if (!part) return;
        const c = part.match(/^\[(\d{1,2})\]$/);
        if (c) { if (onCite) parent.append(el('button', { class: 'c', type: 'button', text: c[1], 'aria-label': `${tr('sources')} ${c[1]}`, onclick: () => onCite(Number(c[1])) })); } else if (/^\*\*.+\*\*$/.test(part)) parent.append(el('strong', { text: part.slice(2, -2) })); else parent.append(part);
      });
    };
    for (const line of String(text).split('\n')) {
      const t = line.trim();
      if (!t) { ul = null; continue; }
      const m = t.match(/^(?:[-•*]|\d{1,2}[.)])\s+(.*)$/);
      if (m) {
        if (!ul) { ul = el('ul'); target.append(ul); }
        const li = el('li');
        // a table row from the website ("12 months | Rate: 7.20% | Yield: 7.40%") reads better as label + value lines
        const cells = m[1].replace(/(\s*\[\d{1,2}\])+\s*$/, '').split(' | ');
        if (cells.length >= 2 && /: /.test(m[1])) {
          li.append(el('strong', { text: cells[0] }));
          cells.slice(1).forEach((c) => { const i = c.lastIndexOf(': '); const row = el('span', { style: 'display:flex;justify-content:space-between;gap:12px;font-size:.93em' }); row.append(el('span', { style: 'opacity:.75', text: (i < 0 ? '' : c.slice(0, i)).replace(/\s*\/\s*/g, ' ') }), el('b', { style: 'white-space:nowrap', text: i < 0 ? c : c.slice(i + 2) })); li.append(row); });
          inline(li, (m[1].match(/(\s*\[\d{1,2}\])+\s*$/) || [''])[0]);
        } else inline(li, m[1]);
        ul.append(li);
      } else { ul = null; const p = el('p'); inline(p, t); target.append(p); }
    }
  }
  // A list whose every item cites the same source as its lead-in line only needs the number once.
  function tidyCites(target) {
    target.querySelectorAll('ul').forEach((ul) => {
      const lead = ul.previousElementSibling; const chips = [...ul.querySelectorAll('.c')];
      const items = ul.children.length;
      if (items < 2 || chips.length !== items) return;
      const n = chips[0].textContent;
      if (!chips.every((c) => c.textContent === n)) return;
      const keep = lead && [...lead.querySelectorAll('.c')].some((c) => c.textContent === n);
      chips.forEach((c, i) => { if (keep || i < chips.length - 1) c.remove(); });
    });
  }
  const scroll = () => { log.scrollTop = log.scrollHeight; };
  const plain = (s) => String(s).replace(/\[\d{1,2}\]/g, '').replace(/\*\*/g, '').replace(/^[-•]\s*/gm, '').replace(/\n+/g, '. ');

  function renderFinal(wrap, bubble, res) {
    const srcBox = el('div', { class: 'src' });
    const hl = (n) => { const s = srcBox.querySelector(`[data-n="${n}"]`); if (s) { s.classList.add('hl'); s.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); s.focus(); setTimeout(() => s.classList.remove('hl'), 1600); } };
    renderText(bubble, res.answer, hl); tidyCites(bubble);
    (res.notices || []).forEach((n) => bubble.append(el('div', { class: `nt ${['pii', 'conflict', 'stale', 'weak'].includes(n.type) ? 'w' : ''}`, role: n.type === 'pii' ? 'alert' : null, text: n.text })));
    if (res.actions && res.actions.length) {
      bubble.append(el('div', { class: 'act' }, res.actions.map((a, i) => el('a', { class: i ? 'alt' : '', href: a.href, target: a.kind === 'call' ? null : '_blank', rel: 'noopener' }, svg(a.kind === 'call' ? 'phone' : 'link', 17), el('span', {}, a.label, a.detail ? el('small', { text: a.detail }) : null)))));
    }
    if (res.citations && res.citations.length) {
      const related = res.citations.every((c) => c.related);
      srcBox.append(el('h4', {}, related ? null : svg('shield', 14), related ? tr('related') : tr('sources')));
      res.citations.forEach((c) => {
        const meta = [c.section ? c.section.split(' > ').pop() : null, c.updated ? `${tr('updated')} ${c.updated}` : (c.checked ? `${tr('checked')} ${c.checked}` : null)].filter(Boolean).join('  |  ');
        srcBox.append(el('a', { class: 'slip', href: c.link || c.url, target: '_blank', rel: 'noopener', 'data-n': c.n, title: tr('open1') }, el('span', { class: 'n', text: String(c.n), 'aria-hidden': 'true' }), el('span', { class: 't' }, el('b', { text: c.title }), el('span', { text: meta || new URL(c.url).pathname })), el('span', { class: 'go' }, svg('link', 16))));
      });
      wrap.append(srcBox);
    }
    // feedback + read aloud
    if (res.id && res.route !== 'smalltalk') {
      const note = el('span', {});
      const fb = (v, btn) => () => { fetch(`${API}/v1/feedback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: res.id, rating: v }) }).catch(() => {}); tools.querySelectorAll('[data-fb]').forEach((b) => b.setAttribute('aria-pressed', 'false')); btn.setAttribute('aria-pressed', 'true'); note.textContent = tr('thanks'); emit('feedback', { id: res.id, rating: v }); };
      const up = el('button', { class: 'ib', type: 'button', 'data-fb': '1', 'aria-label': tr('helpful'), title: tr('helpful'), 'aria-pressed': 'false' }, svg('up', 18));
      const down = el('button', { class: 'ib', type: 'button', 'data-fb': '1', 'aria-label': tr('notHelpful'), title: tr('notHelpful'), 'aria-pressed': 'false', style: 'transform:rotate(180deg)' }, svg('up', 18));
      up.onclick = fb(1, up); down.onclick = fb(-1, down);
      const tools = el('div', { class: 'tools' }, up, down);
      if (state.cfg.widget.voiceOutput && 'speechSynthesis' in window) {
        const sp = el('button', { class: 'ib', type: 'button', 'aria-label': tr('listen'), title: tr('listen'), 'aria-pressed': 'false', onclick: () => speak(plain(res.answer), res.lang, sp) }, svg('speaker', 18));
        tools.append(sp);
        if (state.viaVoice) speak(plain(res.answer), res.lang, sp);
      }
      tools.append(note); wrap.append(tools);
    }
    if (res.followUps && res.followUps.length && (res.abstained || res.route === 'smalltalk' || res.blocked)) {
      wrap.append(el('div', { class: 'fu' }, res.followUps.map((q) => el('button', { class: 'q', type: 'button', text: q, onclick: () => ask(q) }))));
    }
    live.textContent = plain(res.answer).slice(0, 600);
  }

  // ---- voice -----------------------------------------------------------------
  let rec = null;
  function voice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { live.textContent = tr('noVoice'); return; }
    if (rec) { rec.stop(); return; }
    stopSpeak();
    rec = new SR();
    rec.lang = state.uiLang === 'en' && state.lang !== 'auto' ? 'en-IN' : 'hi-IN'; // hi-IN recognises Hindi, Hinglish and Indian English
    if (state.lang === 'en' || (state.lang === 'auto' && browserLang() === 'en')) rec.lang = 'en-IN';
    rec.interimResults = true; rec.maxAlternatives = 1;
    const base = input.value;
    micBtn.classList.add('rec'); micBtn.setAttribute('aria-pressed', 'true'); micBtn.setAttribute('aria-label', tr('micStop')); input.placeholder = tr('listening');
    let finalText = '';
    rec.onresult = (e) => { let t = ''; for (const r of e.results) t += r[0].transcript; finalText = t; input.value = (base ? base + ' ' : '') + t; grow(); };
    rec.onend = () => { micBtn.classList.remove('rec'); micBtn.setAttribute('aria-pressed', 'false'); micBtn.setAttribute('aria-label', tr('mic')); input.placeholder = tr('placeholder'); rec = null; if (finalText.trim()) { state.viaVoice = true; submit(); } };
    rec.onerror = () => { rec && rec.stop(); };
    try { rec.start(); } catch { rec = null; }
  }
  function stopSpeak() { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); if (state.speaking) { state.speaking.setAttribute('aria-pressed', 'false'); state.speaking = null; } }
  function speak(text, lang, btn) {
    if (state.speaking === btn) { stopSpeak(); return; }
    stopSpeak();
    const u = new SpeechSynthesisUtterance(text.slice(0, 900));
    u.lang = lang === 'en' ? 'en-IN' : 'hi-IN';
    const v = window.speechSynthesis.getVoices().find((x) => x.lang === u.lang) || window.speechSynthesis.getVoices().find((x) => x.lang.startsWith(u.lang.slice(0, 2)));
    if (v) u.voice = v;
    u.rate = 0.98;
    u.onend = u.onerror = () => { btn.setAttribute('aria-pressed', 'false'); if (state.speaking === btn) state.speaking = null; };
    state.speaking = btn; btn.setAttribute('aria-pressed', 'true');
    window.speechSynthesis.speak(u);
  }

  // ---- conversation ----------------------------------------------------------
  function submit() { const q = input.value.trim(); if (!q || state.busy) return; input.value = ''; grow(); ask(q); }

  async function ask(q) {
    if (state.busy) return;
    if (!state.open) await toggle(true);
    if (!state.cfg.enabled) return;
    const wel = log.querySelector('.wel'); if (wel) wel.remove();
    state.busy = true; sendBtn.disabled = true;
    log.append(el('div', { class: 'msg u' }, el('div', { class: 'b', text: q })));
    const bubble = el('div', { class: 'b' }, el('span', { class: 'dots' }, el('i'), el('i'), el('i'), tr('thinking')));
    const wrap = el('div', { class: 'msg s' }, bubble);
    log.append(wrap); scroll();
    emit('ask', { question: q });
    let streamed = ''; let final = null;
    try {
      const r = await fetch(`${API}/v1/chat`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify({ question: q, sessionId: state.sessionId || undefined, lang: state.lang, stream: true }) });
      if (r.status === 429 || r.status === 503) { const j = await r.json().catch(() => ({})); throw Object.assign(new Error('busy'), { busy: true, disabled: j.error === 'assistant_disabled' }); }
      if (!r.ok || !r.body) throw new Error('http');
      const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = (frame.match(/^event: (.*)$/m) || [])[1]; const data = (frame.match(/^data: (.*)$/m) || [])[1];
          if (!ev || !data) continue;
          const d = JSON.parse(data);
          if (ev === 'delta') { streamed += d.text; renderText(bubble, streamed, null); scroll(); } else if (ev === 'final') final = d; else if (ev === 'error') throw new Error('server');
        }
      }
      if (!final) throw new Error('incomplete');
      state.sessionId = final.sessionId; try { sessionStorage.setItem('au-saathi-sid', final.sessionId); } catch { /* */ }
      if (state.lang === 'auto' && final.lang && UI[final.lang] && final.lang !== state.uiLang) { state.uiLang = final.lang; input.placeholder = tr('placeholder'); }
      renderFinal(wrap, bubble, final);
      emit('answer', { id: final.id, route: final.route, abstained: final.abstained, citations: final.citations.length });
    } catch (e) {
      bubble.textContent = '';
      bubble.append(el('p', { text: e.busy ? (e.disabled ? tr('disabled') : tr('busy')) : tr('offline') }),
        el('div', { class: 'act' }, el('a', { class: 'alt', href: (state.cfg.channels.contactPage || {}).href || state.cfg.fallbackUrl, target: '_blank', rel: 'noopener', text: tr('goSupport') })));
      live.textContent = bubble.textContent;
      emit('error', { message: String(e.message) });
    } finally { state.busy = false; state.viaVoice = false; sendBtn.disabled = false; scroll(); }
  }

  // ---- optional inline search bar: <div data-au-saathi-search></div> -----------
  function mountSearchBars() {
    document.querySelectorAll('[data-au-saathi-search]').forEach((slot) => {
      if (slot.shadowRoot) return;
      const sh = slot.attachShadow({ mode: 'open' });
      const inp = el('input', { type: 'search', placeholder: slot.dataset.placeholder || tr('search'), 'aria-label': tr('search'), maxlength: '300', enterkeyhint: 'search' });
      const go = () => { const v = inp.value.trim(); if (v) { inp.value = ''; ask(v); } };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      sh.append(el('style', { text: `:host{display:block;font-family:inherit}form{display:flex;gap:8px;background:#fff;border:2px solid ${getComputedStyle(host).getPropertyValue('--p') || '#6A2C91'};border-radius:16px 16px 5px 16px;padding:6px 6px 6px 18px;box-shadow:0 5px 0 rgba(31,20,48,.12)}input{flex:1;min-width:0;border:0;outline:0;font:inherit;font-size:17px;background:none;color:#1F1430;height:44px}button{font:inherit;font-weight:700;border:0;border-radius:11px 11px 3px 11px;background:${getComputedStyle(host).getPropertyValue('--p') || '#6A2C91'};color:#fff;padding:0 22px;height:44px;cursor:pointer}button:focus-visible,input:focus-visible{outline:3px solid #F58220;outline-offset:2px}` }),
        el('form', { role: 'search', onsubmit: (e) => { e.preventDefault(); go(); } }, inp, el('button', { type: 'submit', text: tr('ask') })));
    });
  }

  window.AUSaathi = {
    open: () => toggle(true), close: () => toggle(false), ask: (q) => ask(String(q || '')),
    on: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); }, version: '1.0.0',
  };

  const boot = () => { mountLauncher(); ensureConfig().then(() => { mountSearchBars(); if (ds.open === 'true') toggle(true); }); };
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => idle(boot)); else idle(boot);
})();
