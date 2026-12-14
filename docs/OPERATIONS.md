# Operations and AWS deployment

Status: the application in this repository runs and is tested as a single container. The AWS design below and `deploy/aws/saathi.yaml` are a proposal. **The template has not been deployed or validated.**

## Target architecture

```
Visitor -> CloudFront (+ AWS WAF) -> ALB -> ECS Fargate service "saathi-api"  (2+ tasks, 2 AZs)
                |                               |-> ElastiCache (Redis): sessions, answer cache, rate buckets
                |-> S3: widget bundle           |-> Aurora PostgreSQL Serverless v2 + pgvector: pages, chunks, vectors, logs
                                                |-> Amazon Bedrock (ap-south-1): answer model
EventBridge Scheduler (every 24 h) -> SQS -> ECS task "saathi-crawler" -> Aurora (new snapshot) -> activate
Admin console -> ALB (internal) behind the bank's SSO / VPN
Secrets Manager: admin key, DB credentials    CloudWatch: logs, metrics, alarms    X-Ray: traces
```

### From this prototype to that design

| Prototype | Production | Why |
|---|---|---|
| SQLite file | Aurora PostgreSQL with pgvector | Shared by all tasks; Multi-AZ; point-in-time recovery |
| In-memory index per process | Same in-memory index, loaded from the active snapshot at start and on an "activated" message | Keeps retrieval at a few ms; a 3,400-page corpus fits easily in a 1 GB task |
| In-memory sessions, cache, rate buckets | Redis | Any task can serve any turn; limits hold across tasks |
| In-process crawl started by a timer | Separate Fargate task started by EventBridge through SQS | A crawl cannot slow answers; retries and a dead-letter queue come with the queue |
| Local ONNX embeddings | Same model in the crawler task, or Bedrock Titan embeddings | Query embedding stays local (about 15 ms on CPU) to avoid a network hop |
| Shared admin key | SSO in front of the admin ALB, key kept for automation | Named users in the audit log |

The storage calls are isolated in `src/db.js`, `src/index/store.js` and `src/ops/*`; that is the surface to port.

## Scaling and resilience

- **Stateless API tasks** scale on CPU and on ALB request count per target. Measured: one process answers about 260 requests a second without a model (EVALUATION.md). With a model the limit is the model's throughput quota, not CPU.
- **Model protection:** at most `LLM_MAX_CONCURRENT` calls per task, 20 s timeout, 2 retries with backoff, and a circuit breaker; while it is open, turns are answered extractively. A model outage therefore degrades wording, not availability.
- **Caching:** answers to identical standalone questions are cached for 15 minutes per index version, language and settings version; a refresh or a settings change invalidates them. Widget bundle and config are cacheable at CloudFront.
- **Rate limiting:** token bucket per visitor in the app; AWS WAF rate rules and bot control in front.
- **Load shedding:** above `MAX_IN_FLIGHT` the API answers 503 with `Retry-After` immediately; the widget shows a "busy, try again" message with a link to support.
- **Timeouts:** 30 s request timeout at the API, 20 s at the model, 30 s per page in the crawler.
- **Queues:** crawl jobs and embedding jobs go through SQS with a dead-letter queue; the chat path is synchronous by design (a customer is waiting).
- **Refresh safety:** new snapshots are built beside the live one and activated only if they pass the size check; rollback is one click or one API call.
- **Kill switch:** Assistant settings -> "Assistant is on". Takes effect on the next request; every embed shows a link to AU Bank support.

## High availability and disaster recovery

- Two or more API tasks across two AZs behind the ALB; Aurora Multi-AZ; Redis with a replica.
- Loss of Redis: sessions and cache are lost, answers continue (follow-ups lose context for that conversation).
- Loss of the database writer: the in-memory index keeps serving; logging and crawling pause until failover.
- Loss of the region: restore Aurora from a cross-region snapshot copy, redeploy the stack, run a refresh. The whole corpus can be rebuilt from the public website, so the index RPO is zero in practice; usage logs have the RPO of the snapshot copy (24 h suggested). Target RTO 4 h, untested.

## Environments and secrets

- `dev`, `test`, `prod` as separate stacks (`APP_ENV`), separate databases and separate Bedrock quotas. `test` runs the three evaluation suites on every build; a failed gate blocks promotion.
- Secrets (admin key, database credentials, any API key) live in Secrets Manager and are injected as task secrets. Nothing secret is in the image or the repository. `.env` is for local use only.
- The task role allows `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream` ; the template still has `Resource: "*"` and must be narrowed to the model or inference-profile ARN once it is chosen.

## Hackathon sandbox rules

The AUreka participant guide gives each team one AWS account with USD 100 for everything. How this repository lines up with it:

| Guide rule | Here |
|---|---|
| Build in Mumbai (ap-south-1) | `AWS_REGION` defaults to `ap-south-1`; the template uses the stack region |
| No IAM users or access keys; use roles and SSO | The container gets a task role. Locally use `aws sso login` and `AWS_PROFILE`; never `AWS_ACCESS_KEY_ID` |
| Secrets in Parameter Store or Secrets Manager, never in code or Git | Admin key is a Secrets Manager secret. `.env`, `data/`, `*.key` and `*.zip` are git-ignored. If the Claude API key is used in AWS, add it as a second secret; do not put it in the task environment |
| Tag everything with Owner and Project | Deploy with `--tags Owner=<name> Project=<team>`; CloudFormation applies them to every resource and the service passes them to its tasks |
| CloudWatch retention 3 to 7 days | `LogRetentionDays` defaults to 7 |
| Avoid NAT Gateways | In the sandbox pass public subnets as `PrivateSubnets` with `AssignPublicIp=ENABLED`; the task security group still only accepts the load balancer |
| Avoid OpenSearch Serverless, Aurora, Redis, EKS | Not used. The index is in-process over SQLite, which is the "small in-app index" the guide recommends. The target architecture above is for production, not for the sandbox |
| Load balancers bill hourly | The template creates one ALB. Delete the stack after each session |
| Cap Bedrock loops, set max_tokens, log token usage | No agent loop; at most two model calls a turn, `LLM_MAX_TOKENS` 700, 2 retries, `LLM_DAILY_CALL_LIMIT`, tokens logged per turn |
| No fine-tuning or provisioned throughput | On-demand calls only |
| Synthetic or public data only | Only public au.bank.in pages are indexed; questions are stored with personal data masked |
| No load tests or scans against systems you do not own | `npm run loadtest` starts its own server on 127.0.0.1. The crawler obeys robots.txt and stops when challenged |
| Nothing wider than needed open to 0.0.0.0/0 | Only 443 on the load balancer |

Deploy and remove in one step each:

```
aws cloudformation deploy --profile team --region ap-south-1 --stack-name saathi-dev --template-file deploy/aws/saathi.yaml --capabilities CAPABILITY_IAM --tags Owner=<name> Project=<team> --parameter-overrides Environment=dev AssignPublicIp=ENABLED ...
aws cloudformation delete-stack --profile team --region ap-south-1 --stack-name saathi-dev
```

The template is still unvalidated. Expected idle cost while the stack is up is the ALB plus one 1 vCPU / 2 GB Fargate task; check Budgets after the first hour. Not confirmed: that `BEDROCK_MODEL_ID` is enabled in the sandbox account in ap-south-1.

## Monitoring

- `GET /v1/health` (liveness) and `GET /v1/version` (index version, page count, model, last refresh).
- `GET /v1/admin/metrics` exposes Prometheus text: turns, abstentions, blocks, cache hits, rate-limited, shed, model fallbacks, latency quantiles, index size, open conflicts.
- Suggested alarms: no successful refresh in 36 h; failing pages above 5%; abstain rate above 25% over 1 h; p95 above 4 s over 10 min; model fallback rate above 5%; any 5xx burst.
- The admin console shows the same data for people: Overview, Content refresh, Usage and cost.

## Cost per interaction

The Usage and cost page reports the measured model cost from actual token counts and the prices in `LLM_PRICE_IN` / `LLM_PRICE_OUT`. In this build it reads ₹0 because no model is connected.

Formula: `cost = (input_tokens x price_in + output_tokens x price_out) / 1,000,000 x USD_INR + infrastructure share`.

A typical grounded turn sends about 2,500 to 3,000 input tokens (instructions plus up to 8 passages) and receives 150 to 250 output tokens; Hindi and follow-up turns add one short rewrite call. The instruction block is marked for prompt caching, and identical questions are served from the answer cache at no model cost. Put the current Bedrock price for the chosen model into the two price settings to get a real number; the ₹1.4 per interaction in the proposal is an estimate that this build has not confirmed. The infrastructure share shown in the console (₹0.45) is an assumption for a small always-on footprint and should be replaced with the actual bill divided by turns.

## Runbook

| Situation | Action |
|---|---|
| Wrong or outdated answers after a refresh | Admin -> Versions and rollback -> roll back the content index. Then check Content refresh for the cause |
| Assistant misbehaving | Admin -> Assistant settings -> switch off. Investigate with Test a question |
| Refresh fails with "blocked" | The site's bot protection is challenging the crawler. Ask the web team to allow-list the user agent / egress IP. The current index keeps serving |
| Two pages disagree | Admin -> Conflicts. Fix the website, refresh, mark resolved |
| Many "couldn't answer" | Admin -> Usage and cost -> questions the website couldn't answer. These are content gaps or missing synonyms (`src/nlu/lexicon.js`) |
| Model errors | Answers continue in extractive mode. Check Bedrock quotas and the `llm_fallback` metric |
| Rotate the admin key | Update the secret, restart tasks |

## CLI

```
node src/cli.js crawl [--limit N] [--force] [--from <dir>]
node src/cli.js embed
node src/cli.js status
node src/cli.js rollback <snapshotId>
```
