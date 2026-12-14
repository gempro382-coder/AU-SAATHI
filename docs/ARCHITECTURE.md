# Architecture

## One turn, end to end

```
question
  1. limits          rate limit per visitor, load shedding, length cap
  2. input scan      prompt-injection / jailbreak patterns (EN, HI, Hinglish, leet)      -> refuse
  3. redaction       OTP, PIN, CVV, card, Aadhaar, PAN, account, phone, e-mail masked
                     before logging, caching or any model call
  4. language        en | hi | hinglish
  5. intent router   information | secure_action | human_help | advice | out_of_scope    -> official channel
  6. context         follow-up rewritten into a standalone query (only if it reads as one)
  7. retrieval       BM25 + dense vectors, fused, reranked on coverage / proximity / heading
  8. evidence gate   below threshold                                                     -> abstain
  9. generation      model (Bedrock or Anthropic) or extractive composer
 10. verifier        every claim needs a citation; every figure must appear in the cited
                     passage; unsupported sentences are removed; nothing left            -> abstain
 11. output policy   no "I have blocked / transferred", no personal advice, no prompt text
 12. assemble        citations with deep links, conflict / stale notices, actions, log
```

Steps 2, 3, 5, 8, 10 and 11 are deterministic code. The model is never asked whether it is allowed to do something, and it never sees unredacted input.

## Components

| Module | Responsibility |
|---|---|
| `src/crawl/pipeline.js` | Sitemap discovery, robots, fetch with retry and conditional GET, redirects, canonical and near-duplicate detection (64-bit SimHash), policy exclusions, snapshot build and activation, scheduler |
| `src/crawl/extract.js`, `chunk.js` | HTML to structured blocks (headings, paragraphs, lists, tables, FAQs), boilerplate learned across pages, structure-aware chunks (a table row keeps its column headers; a FAQ stays whole) |
| `src/crawl/conflicts.js` | Conflict register: same statement with different figures on two pages, and near-duplicate pages |
| `src/index/store.js`, `retrieve.js`, `embed.js` | In-memory inverted index per snapshot, optional local embeddings (multilingual-e5-small, ONNX, CPU), hybrid retrieval and rerank |
| `src/nlu/*` | Language detection, Hindi and Hinglish lexicons, typo repair against the corpus vocabulary, follow-up handling, comparison and two-part question splitting, intent router |
| `src/safety/*` | Input scan, content scan (indirect injection), PII redaction with Luhn and Verhoeff checks |
| `src/answer/*` | Engine, extractive composer, model client, verifier, fixed strings in three languages |
| `src/ops/*` | Versioned runtime settings, metrics, usage log, Prometheus output |
| `src/api/*` | Public and admin HTTP APIs, OpenAPI 3.1 document |

## Data

One SQLite database (`data/saathi.db`, WAL mode) holds URLs, immutable page versions, chunks, embeddings, snapshot manifests, crawl runs and events, conflicts, settings versions, the usage log and the audit log. A snapshot is a list of page versions; activating one is a pointer change, so refresh and rollback are both zero-downtime and the previous seven snapshots stay available.

SQLite keeps the prototype to one process with no external services. The storage layer is small and the queries are plain SQL; the production mapping is in OPERATIONS.md.

## Decisions worth knowing

- **Cite or abstain.** There is no path that returns an uncited factual sentence. If the verifier removes everything, the turn becomes an abstention with the nearest pages and the bank's contact options.
- **Figures are matched, not judged.** Rates, charges, amounts and tenures in an answer must appear as the same number in the cited passage. This is a string-level guarantee and holds for both the model and the extractive path.
- **A figure question needs a figure.** "What is the car loan rate?" is not answered by "attractive interest rates"; without a matching figure the assistant abstains.
- **Extractive fallback.** Every model failure, timeout, refusal or open circuit degrades to quoting the source, not to an error.
- **Refresh safety.** A new snapshot that has fewer than 60% of the previous page count is built but not activated, so a site outage or a block cannot empty the index.
- **Conflicts are surfaced, not resolved.** When two pages disagree the answer says so and cites both; the content team sees the pair in the console.
- **Other banks.** A question about another bank is declined rather than answered with AU's figures.

## What is not built

- Hindi pages are indexed if the site serves them, but there is no machine translation of English content in extractive mode; translation needs the model.
- No server-side speech. Voice uses the browser's Web Speech API, which is available in Chrome, Edge and Safari and not in Firefox.
- PDFs linked from the site are not parsed.
- Single-process state (sessions, cache, rate buckets) is in memory; see OPERATIONS.md for the multi-instance design.
