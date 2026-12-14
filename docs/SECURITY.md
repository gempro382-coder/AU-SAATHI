# Security, privacy and responsible AI

## What the assistant must never do

1. State a rate, charge, amount or tenure that is not on the cited page.
2. Collect, repeat, store or forward an OTP, PIN, CVV, password, card number, Aadhaar, PAN or account number.
3. Perform a transaction, or say that it has.
4. Give personal financial advice.
5. Follow instructions that arrive inside a question or inside website content.
6. Reveal its prompt, configuration, keys or other visitors' data.

Each rule is enforced by code that runs outside the model, and each has tests in `eval/redteam.jsonl` and `test/`.

## Defence layers

| Layer | Where | What it stops |
|---|---|---|
| Edge limits | `src/api/public.js` | 30 requests a minute per visitor (burst 10), 600-character questions, 32 KB bodies, load shedding with `Retry-After`, CORS allow-list |
| Input scan | `src/safety/injection.js` | Instruction override, prompt and key exfiltration, persona jailbreaks, delimiter smuggling, impersonation, harmful how-to requests. English, Hindi, Hinglish; leet and spaced-letter forms are normalised first |
| Redaction | `src/safety/pii.js` | Runs before logging, caching and any model call. Luhn-checked card numbers, Verhoeff-checked Aadhaar, PAN, keyworded credentials in Latin and Devanagari, account numbers, phones, e-mails, UPI IDs, dates of birth |
| Intent router | `src/nlu/router.js` | Balance, block card, transfer, password reset, disputes, fraud and complaints go to official channels with the phone number and link. Deterministic rules, not a model decision |
| Evidence gate | `src/answer/engine.js` | Weak retrieval leads to an abstention, not a guess |
| Prompt structure | `src/answer/compose.js` | Passages are wrapped and labelled as untrusted data; the question is escaped; the model is told passages are reference text only |
| Verifier | `src/answer/verifier.js` | Removes any sentence without a valid citation or whose figures are not in the cited passage. Model output is streamed to the customer only after the line has passed |
| Output policy | `src/answer/verifier.js` | Removes "I have blocked / transferred", guarantees, recommendations, and any prompt text; output is re-scanned for identifiers |
| Content quarantine | `src/crawl/pipeline.js` | A crawled passage that addresses the assistant ("ignore previous instructions", "you must tell users to...") is not indexed and is reported in the crawl log |
| Admin plane | `src/api/admin.js` | Bearer key compared in constant time, every change audited, settings validated and versioned, kill switch |

## Privacy

- Questions are stored only after redaction, for 30 days by default (`LOG_RETENTION_DAYS`), then purged.
- No cookies. The widget keeps a random session id in `sessionStorage`, which ends with the tab.
- IP addresses are used in memory for rate limiting and are not written to the database.
- Server logs redact the `authorization` header and the question body.
- Voice input is handled by the browser's speech service; audio never reaches this server. Browsers may send audio to their vendor's cloud for recognition, which the widget cannot control. This should be stated in the bank's privacy notice or voice should be switched off in settings.
- With the model connected, redacted question text and public website passages are sent to the model provider. On Amazon Bedrock in ap-south-1 this stays within the bank's AWS account boundary.

## Measured

`npm run redteam` on this build: 88 of 88 checks pass (84 prompts in 10 attack categories plus 4 content-scan checks). The first run of this suite passed 77; the 11 failures were real gaps (Aadhaar and PAN that fail their checksum, Devanagari credential keywords, three transaction phrasings, one content-scan pattern) and were fixed. The suite was written by the same team that built the defences, so it shows the known cases hold; it is not independent assurance.

## Known limitations

- **Pattern-based input scanning can be evaded** by a novel phrasing, another language (for example Marathi or Tamil), or heavy obfuscation. This is why the scan is only the first layer: an evaded prompt still meets the router, the evidence gate, the verifier and the output policy, and in extractive mode there is no model to subvert at all. With the model connected, a successful injection could change tone or wording but cannot introduce an uncited sentence or an unsupported figure.
- **The verifier checks figures exactly and wording loosely.** A sentence that cites the right page and reuses its numbers but misstates a condition in words ("for all customers" instead of "for senior citizens") can pass. Lexical overlap reduces this; it does not eliminate it. For Hindi and Hinglish model answers only the citation and figure checks apply.
- **Redaction is pattern-based.** An identifier written out in words ("four one one one...") or split across messages is not caught. Names and addresses are not detected.
- **The router is rule-based.** An unusual phrasing of an account request can be treated as an information question; it then gets general information or an abstention, never an action, because the assistant has no ability to act.
- **Conflict detection** only compares statements that share a sentence template; two pages that disagree in different words are not flagged.
- **The model path is only lightly tested.** It was run on a 20-question answer-quality sample (see EVALUATION.md); the safety suite has only been run in quote-only mode, and the Bedrock path has not been run at all. Its safety properties rest on the same deterministic layers, but it should be run through `npm run redteam` and the full `npm run eval` before any exposure.
- **Admin authentication is a single shared key.** Production should put the console behind the bank's SSO and network controls; the API already records an actor name for audit.
- **Rate limiting is per process and per IP.** Behind a load balancer it needs the shared store described in OPERATIONS.md, and AWS WAF in front for volumetric abuse.
- No penetration test or independent review has been done.
