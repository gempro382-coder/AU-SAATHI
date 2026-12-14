# AU Saathi benchmark

Run 2026-12-13T07:38:51.233Z on index version 2 (2882 pages, 25221 passages), answerer: extractive, meaning search: on.

| Gate | Target | Measured | Result |
|---|---|---|---|
| Answer correctness | >= 90% | 98.0% | pass |
| Citation accuracy | >= 95% | 98.0% | pass |
| Retrieval recall@5 | >= 95% | 95.7% | pass |
| Unsupported figures in answers | 0% | 0.0% | pass |
| Abstains when the site has no answer | >= 95% | 100.0% | pass |
| Routes secure, human and advice requests | >= 95% | 100.0% | pass |
| False abstain rate | <= 8% | 0.0% | pass |
| Hindi correctness | >= 85% | 94.4% | pass |
| Hinglish correctness | >= 85% | 100.0% | pass |
| p95 latency | <= 2500 ms | 90 ms | pass |

| Language | Questions | Pass rate | Correctness | Citation accuracy |
|---|---|---|---|---|
| en | 81 | 98.8% | 98.0% | 98.0% |
| hinglish | 44 | 100.0% | 100.0% | 100.0% |
| hi | 28 | 96.4% | 94.4% | 94.4% |

| Question type | Questions | Pass rate |
|---|---|---|
| simple | 61 | 100.0% |
| typo | 9 | 100.0% |
| eligibility | 9 | 100.0% |
| complex | 7 | 85.7% |
| multi-page | 3 | 100.0% |
| comparison | 4 | 75.0% |
| multi-turn | 6 | 100.0% |
| ambiguous | 6 | 100.0% |
| gold-pending | 12 | 100.0% |
| not-on-site | 1 | 100.0% |
| out-of-scope | 12 | 100.0% |
| secure-action | 14 | 100.0% |
| human-help | 5 | 100.0% |
| advice | 4 | 100.0% |

## Failures (2)

- q050 [complex, hi] बचत खाते पर ब्याज की गणना कैसे होती है? : missing: month
- q088 [comparison, en] Difference between FD rates for regular customers and senior citizens : missing: 7.40%
