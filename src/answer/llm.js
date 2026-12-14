// Model access. One narrow interface (`streamText`) with three back ends:
//
//   bedrock     Claude on Amazon Bedrock (the competition sandbox / production)
//   anthropic   Claude API directly
//   extractive  no model at all - answers are assembled verbatim from retrieved
//               passages. This is also the automatic fallback whenever a model
//               is unavailable, slow, or failing, so the assistant degrades to
//               "quoted, cited search" instead of going down.
//
// The model has no tools and no secrets in its prompt. Its only inputs are the
// customer's (redacted) question and passages retrieved from approved pages.
import config from '../config.js';
import { getSetting, setSetting } from '../db.js';

// --- spend guard: a hard daily cap on model calls, shared by every process that uses this database.
// When the cap is reached the assistant keeps working in quote-only mode until midnight (UTC).
const DAILY_LIMIT = Number(process.env.LLM_DAILY_CALL_LIMIT ?? 300);
const dayKey = () => `llm_calls:${new Date().toISOString().slice(0, 10)}`;
export function llmBudget() { let used = 0; try { used = Number(getSetting(dayKey()) || 0); } catch { /* db not ready */ } return { limit: DAILY_LIMIT, used, left: Math.max(0, DAILY_LIMIT - used) }; }
function spendOne() { const b = llmBudget(); if (b.left <= 0) throw new Error('daily model call limit reached'); try { setSetting(dayKey(), b.used + 1); } catch { /* ignore */ } }

let client = null; let provider = null; let initError = null;

function credentialsFor() {
  const e = process.env;
  const aws = e.AWS_ACCESS_KEY_ID || e.AWS_PROFILE || e.AWS_WEB_IDENTITY_TOKEN_FILE || e.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || e.AWS_CONTAINER_CREDENTIALS_FULL_URI || e.AWS_BEARER_TOKEN_BEDROCK;
  const anthropic = e.ANTHROPIC_API_KEY || e.ANTHROPIC_AUTH_TOKEN;
  return { aws: Boolean(aws), anthropic: Boolean(anthropic) };
}

export function resolveProvider() {
  const want = config.llm.provider;
  if (want !== 'auto') return want;
  const c = credentialsFor();
  return c.aws ? 'bedrock' : c.anthropic ? 'anthropic' : 'extractive';
}

async function getClient() {
  if (client || initError) return client;
  provider = resolveProvider();
  try {
    if (provider === 'bedrock') {
      const { AnthropicBedrockMantle } = await import('@anthropic-ai/bedrock-sdk');
      client = new AnthropicBedrockMantle({ awsRegion: config.llm.bedrockRegion, maxRetries: config.llm.retries, timeout: config.llm.timeoutMs });
    } else if (provider === 'anthropic') {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      client = new Anthropic({ maxRetries: config.llm.retries, timeout: config.llm.timeoutMs });
    }
  } catch (e) { initError = e; client = null; }
  return client;
}

export function modelId() {
  const p = provider || resolveProvider();
  return p === 'bedrock' ? config.llm.bedrockModel : p === 'anthropic' ? config.llm.anthropicModel : 'extractive';
}

// --- resilience: bounded concurrency + circuit breaker ----------------------
let inFlight = 0; const waiters = [];
async function acquire() {
  if (inFlight < config.llm.maxConcurrent) { inFlight++; return; }
  await new Promise((resolve, reject) => {
    const w = { resolve, timer: setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error('model queue timeout')); }, 4000) };
    waiters.push(w);
  });
}
function release() {
  const w = waiters.shift();
  if (w) { clearTimeout(w.timer); w.resolve(); } else inFlight--;
}

const breaker = { failures: 0, openUntil: 0 };
export function llmHealth() {
  return { provider: provider || resolveProvider(), model: modelId(), budget: llmBudget(), switchedOff: config.llm.provider === 'extractive' && Boolean(process.env.ANTHROPIC_API_KEY || process.env.AWS_ACCESS_KEY_ID), circuitOpen: Date.now() < breaker.openUntil, consecutiveFailures: breaker.failures, inFlight, queued: waiters.length, initError: initError ? String(initError.message) : null };
}
export const llmAvailable = () => resolveProvider() !== 'extractive' && !initError && Date.now() >= breaker.openUntil && llmBudget().left > 0;

/**
 * Stream a completion. Yields text deltas; returns usage via the `done` callback.
 * Throws on failure - callers fall back to the extractive composer.
 * @param {{system:string, user:string, maxTokens?:number, signal?:AbortSignal, onUsage?:(u:{in:number,out:number})=>void}} req
 */
export async function* streamText(req) {
  const c = await getClient();
  if (!c) throw initError || new Error('no model provider configured');
  if (Date.now() < breaker.openUntil) throw new Error('model circuit open');
  spendOne();
  await acquire();
  try {
    const stream = c.messages.stream({
      model: modelId(),
      max_tokens: req.maxTokens || config.llm.maxOutputTokens,
      // Short, grounded answers: no extended reasoning needed, lowest latency.
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
      // The system prompt is identical for every request -> cacheable prefix.
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: req.user }],
    }, { signal: req.signal });
    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield event.delta.text;
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === 'refusal') throw new Error('model refused');
    const u = final.usage || {};
    req.onUsage?.({ in: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), out: u.output_tokens || 0 });
    breaker.failures = 0;
  } catch (e) {
    if (!req.signal?.aborted) {
      breaker.failures++;
      // five consecutive failures: stop calling the model for 30 s
      if (breaker.failures >= 5) { breaker.openUntil = Date.now() + 30_000; breaker.failures = 0; }
    }
    throw e;
  } finally { release(); }
}

/** Non-streaming helper for short utility calls (query rewrite). */
export async function completeText(req) {
  let out = '';
  for await (const d of streamText(req)) out += d;
  return out;
}

export function costInr(tokensIn, tokensOut) {
  const usd = (tokensIn * config.llm.price.in + tokensOut * config.llm.price.out) / 1_000_000;
  return usd * config.llm.usdInr;
}
