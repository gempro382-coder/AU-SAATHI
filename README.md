# AU Saathi

A conversational search assistant for the public AU Small Finance Bank website (au.bank.in). It answers in English, Hindi and Hinglish, shows the source page for every claim, and says so when the website has no answer.

Built by Team Rockstars for the AU Bank AI Discovery Challenge, Use Case 1. This is a prototype and not an official AU Small Finance Bank service.

## What is in the box

| Part | Where | What it does |
|---|---|---|
| Crawler and index | `src/crawl`, `src/index` | Reads the sitemap, respects robots.txt, handles redirects, duplicates and exclusions, builds versioned index snapshots, detects stale and conflicting pages, refreshes every 24 h |
| Answer engine | `src/answer`, `src/nlu`, `src/safety` | Language detection, typo repair, intent routing, hybrid retrieval, cite-or-abstain answers, a verifier that removes any sentence whose figures are not in the cited passage |
| Public API | `src/api/public.js` | `POST /v1/chat` (JSON or streaming), `/v1/search`, `/v1/sources`, `/v1/feedback`, `/v1/health`, `/v1/version` |
| Admin API and console | `src/api/admin.js`, `web/admin` | Refresh on demand, crawl status and failures, page inventory, conflict register, index and settings rollback, usage and cost, benchmark results, question tracer |
| Widget | `widget/` | One script tag or an npm import; shadow DOM; voice in and out; guided topics; configurable branding |
| Benchmark | `eval/` | Answer-quality benchmark, safety suite, load test. Reports are generated, never typed |
| Tests | `test/` | 37 unit and end-to-end tests |

## Run it

Needs Node.js 22.13 or newer (built and tested on 24).

```
npm install
npm run build:widget
npm start
npm run start:free   # same, but never calls the paid model (quote-only answers)
```

Then open http://127.0.0.1:8787 for the demo page, `/admin/` for the console (the key is printed to `data/admin.key`), and `/docs/` for the API reference.

### Load content

The repository ships with four saved sample pages so everything works offline:

```
node src/cli.js crawl --from test/fixtures/site
```

To index the real site (about 3,400 sitemap URLs), run `npm run crawl`, or press "Refresh content now" in the admin console. See "Crawling the live site" below first.

### Turn on the language model

With no credentials the assistant runs in extractive mode: answers are exact quotes from the website, in the website's language, with a short lead-in in the customer's language. To get rewritten and translated answers set either:

- AWS credentials with Bedrock access (`AWS_REGION`, `BEDROCK_MODEL_ID`), or
- `ANTHROPIC_API_KEY`.

The model path uses the same retrieval, the same verifier and the same abstain rules; if the model fails or times out the engine falls back to extractive mode for that turn. The model path was exercised through the Claude API on a 20-question sample (18 of 20 pass, p95 4.5 s); the Bedrock path has not been run, because no sandbox credentials were available on the build machine.

## Check it

```
npm test            # 37 unit and end-to-end tests
npm run eval        # answer-quality benchmark -> eval/reports/results.{json,md}
npm run redteam     # safety suite            -> eval/reports/redteam.json
npm run loadtest    # concurrency ramp + spike -> eval/reports/loadtest.json
```

Current measured results are in [docs/EVALUATION.md](docs/EVALUATION.md). The full run is on the crawled site (2,882 pages, 153 questions) in extractive mode; the model was measured on a 20-question sample only.

## Crawling the live site

- The crawler identifies itself honestly (`AUSaathiBot/1.0`), follows robots.txt, fetches 4 pages at a time with a pause between requests, and uses conditional requests so unchanged pages cost almost nothing.
- au.bank.in sits behind Cloudflare. If the crawler is challenged it records the block and stops after 8 consecutive blocks. It does not try to get around a challenge. For production the bank should allow-list the crawler's user agent or IP range.
- In this build the scheduled crawl is switched off in `.env` (`CRAWL_AUTO=false`), so nothing contacts the live site until you run a refresh yourself.

## Hackathon sandbox rules

How this repository follows the AUreka AWS participant guide (region, budget, secrets, tagging, clean-up) is in [docs/OPERATIONS.md](docs/OPERATIONS.md#hackathon-sandbox-rules). In short: Mumbai region, task role instead of access keys, secrets in Secrets Manager, no NAT Gateway or OpenSearch Serverless, capped model calls, public website data only.

## Documents

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how a question becomes an answer, data model, design decisions
- [docs/SECURITY.md](docs/SECURITY.md): threat model, the defence layers, privacy, known limitations
- [docs/EVALUATION.md](docs/EVALUATION.md): benchmark design, measured results, how to reproduce
- [docs/OPERATIONS.md](docs/OPERATIONS.md): AWS deployment, scaling, cost per interaction, monitoring, HA and DR, runbook
- `/docs/` on the running server: API reference generated from `/openapi.json`
- [widget/README.md](widget/README.md): embedding guide
