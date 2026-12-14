// OpenAPI 3.1 description of the public and admin API (served at /openapi.json).
import config from '../config.js';

const json = (schema) => ({ content: { 'application/json': { schema } } });
const ref = (n) => ({ $ref: `#/components/schemas/${n}` });
const err = (d) => ({ description: d, ...json(ref('Error')) });
const admin = [{ adminKey: [] }];

export function openapi() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'AU Saathi API', version: config.version,
      description: 'Grounded conversational search over AU Small Finance Bank\'s public website. Every answer is built from retrieved website passages, verified, and returned with citations.\n\n**Versioning**: the major version is in the path (`/v1`). Additive changes ship inside a version; breaking changes get a new path and the previous version stays available for 6 months.\n\n**Rate limits**: 30 requests / minute per client (burst 10). `429` responses carry `Retry-After`.',
    },
    servers: [{ url: '/', description: 'This deployment' }],
    tags: [{ name: 'Chat' }, { name: 'Discovery' }, { name: 'Platform' }, { name: 'Admin: content' }, { name: 'Admin: configuration' }, { name: 'Admin: observability' }],
    paths: {
      '/v1/chat': { post: { tags: ['Chat'], summary: 'Ask a question', description: 'Returns JSON, or a Server-Sent Events stream (`meta`, `delta`*, `final`) when `stream` is true or `Accept: text/event-stream` is sent. Streamed text has already passed the verifier.', requestBody: { required: true, ...json(ref('ChatRequest')) }, responses: { 200: { description: 'Answer', content: { 'application/json': { schema: ref('ChatResponse') }, 'text/event-stream': { schema: { type: 'string' } } } }, 400: err('Invalid request'), 429: err('Rate limited'), 503: err('Assistant disabled or shedding load') } } },
      '/v1/chat/{sessionId}/turn': { post: { tags: ['Chat'], summary: 'Follow-up turn in an existing conversation', description: 'Server-side context is kept for 30 minutes and at most 20 turns.', parameters: [{ name: 'sessionId', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { required: true, ...json(ref('ChatRequest')) }, responses: { 200: { description: 'Answer', ...json(ref('ChatResponse')) }, 429: err('Rate limited') } } },
      '/v1/search': { get: { tags: ['Discovery'], summary: 'Conversational search bar: ranked pages, no generation', parameters: [{ name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 2, maxLength: 200 } }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 10 } }], responses: { 200: { description: 'Results', ...json({ type: 'object', properties: { query: { type: 'string' }, lang: { type: 'string' }, results: { type: 'array', items: ref('SearchResult') } } }) } } } },
      '/v1/sources': { get: { tags: ['Discovery'], summary: 'Resolve a cited page (freshness, sections, open conflicts)', parameters: [{ name: 'url', in: 'query', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Source record', ...json({ type: 'object' }) }, 404: err('Not in the current index') } } },
      '/v1/feedback': { post: { tags: ['Chat'], summary: 'Thumbs up / down for an answer', requestBody: { required: true, ...json({ type: 'object', required: ['id', 'rating'], properties: { id: { type: 'string', description: 'ChatResponse.id' }, rating: { type: 'integer', enum: [1, -1] }, reason: { type: 'string', maxLength: 300, description: 'PII-redacted before storage' } } }) }, responses: { 200: { description: 'Recorded' }, 404: err('Unknown answer id') } } },
      '/v1/widget/config': { get: { tags: ['Platform'], summary: 'Public widget configuration (branding, languages, suggestions, journeys, kill switch)', responses: { 200: { description: 'Configuration', ...json({ type: 'object' }) } } } },
      '/v1/health': { get: { tags: ['Platform'], summary: 'Liveness / readiness', responses: { 200: { description: 'ok | degraded' } } } },
      '/v1/version': { get: { tags: ['Platform'], summary: 'Service, index snapshot, model and configuration versions', responses: { 200: { description: 'Versions' } } } },

      '/v1/admin/status': { get: { tags: ['Admin: content'], security: admin, summary: 'Crawl status, last successful update, index and health counters', responses: { 200: { description: 'Status' }, 401: err('Admin key required') } } },
      '/v1/admin/refresh': { post: { tags: ['Admin: content'], security: admin, summary: 'Trigger an on-demand content refresh', requestBody: json({ type: 'object', properties: { force: { type: 'boolean', description: 'Ignore conditional GET and the shrink guard' }, limit: { type: 'integer' }, note: { type: 'string' } } }), responses: { 202: { description: 'Started' }, 409: err('A refresh is already running') } } },
      '/v1/admin/refresh/cancel': { post: { tags: ['Admin: content'], security: admin, summary: 'Cancel the running refresh', responses: { 200: { description: 'Result' } } } },
      '/v1/admin/crawl/runs': { get: { tags: ['Admin: content'], security: admin, summary: 'Recent crawl runs with counters', responses: { 200: { description: 'Runs' } } } },
      '/v1/admin/crawl/runs/{id}/events': { get: { tags: ['Admin: content'], security: admin, summary: 'Crawl log (failures, redirects, quarantined content)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], responses: { 200: { description: 'Events' } } } },
      '/v1/admin/urls': { get: { tags: ['Admin: content'], security: admin, summary: 'URL inventory by status (indexed, failed, excluded, redirected, duplicate, stale, outdated ...)', parameters: [{ name: 'status', in: 'query', schema: { type: 'string' } }, { name: 'q', in: 'query', schema: { type: 'string' } }], responses: { 200: { description: 'URLs' } } } },
      '/v1/admin/conflicts': { get: { tags: ['Admin: content'], security: admin, summary: 'Conflict register: pages that disagree', responses: { 200: { description: 'Conflicts' } } } },
      '/v1/admin/conflicts/{id}': { post: { tags: ['Admin: content'], security: admin, summary: 'Resolve / ignore / reopen a conflict', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], responses: { 200: { description: 'Updated' } } } },
      '/v1/admin/snapshots': { get: { tags: ['Admin: content'], security: admin, summary: 'Index snapshots retained for rollback', responses: { 200: { description: 'Snapshots' } } } },
      '/v1/admin/snapshots/{id}/activate': { post: { tags: ['Admin: content'], security: admin, summary: 'Roll the live index back (or forward) to a snapshot', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], responses: { 200: { description: 'Activated' }, 404: err('Unknown snapshot') } } },
      '/v1/admin/config': { get: { tags: ['Admin: configuration'], security: admin, summary: 'Active runtime configuration and version history', responses: { 200: { description: 'Configuration' } } }, put: { tags: ['Admin: configuration'], security: admin, summary: 'Save a new configuration version and activate it', requestBody: json({ type: 'object', required: ['config'], properties: { config: { type: 'object' }, note: { type: 'string' } } }), responses: { 200: { description: 'Saved' }, 400: err('Validation failed') } } },
      '/v1/admin/config/versions/{id}/activate': { post: { tags: ['Admin: configuration'], security: admin, summary: 'Roll configuration back to an earlier version (0 = built-in defaults)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], responses: { 200: { description: 'Activated' } } } },
      '/v1/admin/dashboard': { get: { tags: ['Admin: observability'], security: admin, summary: 'Usage, latency percentiles, abstention, cost per interaction', parameters: [{ name: 'hours', in: 'query', schema: { type: 'integer' } }], responses: { 200: { description: 'Aggregates' } } } },
      '/v1/admin/interactions': { get: { tags: ['Admin: observability'], security: admin, summary: 'Audit trail of answered turns (PII-redacted)', responses: { 200: { description: 'Turns' } } } },
      '/v1/admin/audit': { get: { tags: ['Admin: observability'], security: admin, summary: 'Administrator action log', responses: { 200: { description: 'Entries' } } } },
      '/v1/admin/metrics': { get: { tags: ['Admin: observability'], security: admin, summary: 'Prometheus metrics', responses: { 200: { description: 'text/plain exposition format' } } } },
      '/v1/admin/debug/ask': { post: { tags: ['Admin: observability'], security: admin, summary: 'Ask with the full retrieval and decision trace', responses: { 200: { description: 'Response + trace' } } } },
      '/v1/admin/eval': { get: { tags: ['Admin: observability'], security: admin, summary: 'Latest benchmark, red-team and load-test reports', responses: { 200: { description: 'Reports' } } } },
    },
    components: {
      securitySchemes: { adminKey: { type: 'http', scheme: 'bearer', description: 'Administrator key (ADMIN_API_KEY).' } },
      schemas: {
        ChatRequest: { type: 'object', required: ['question'], properties: { question: { type: 'string', maxLength: 600, description: 'Customer message. PII is redacted server-side before any processing.' }, sessionId: { type: 'string', description: 'Returned by the first turn; send it back to keep context.' }, lang: { type: 'string', enum: ['auto', 'en', 'hi', 'hinglish'], default: 'auto' }, stream: { type: 'boolean', default: false } } },
        ChatResponse: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Trace id; use it for feedback.' }, sessionId: { type: 'string' },
            route: { type: 'string', enum: ['information', 'advice', 'secure_action', 'human_help', 'out_of_scope', 'smalltalk', 'refused', 'rejected'] },
            lang: { type: 'string', enum: ['en', 'hi', 'hinglish'] },
            answer: { type: 'string', description: 'Plain text with light markdown (`- ` bullets, `**bold**`) and `[n]` citation markers.' },
            citations: { type: 'array', items: ref('Citation') },
            notices: { type: 'array', items: { type: 'object', properties: { type: { type: 'string', enum: ['pii', 'conflict', 'stale', 'advice', 'rates', 'weak', 'language', 'scope'] }, text: { type: 'string' } } } },
            actions: { type: 'array', description: 'Official channels to hand the customer to.', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, detail: { type: ['string', 'null'] }, href: { type: 'string' }, kind: { type: 'string', enum: ['call', 'link'] } } } },
            followUps: { type: 'array', items: { type: 'string' } },
            abstained: { type: 'boolean', description: 'True when no reliable answer was found on the website.' },
            blocked: { type: 'boolean', description: 'True when the message was refused by a safety gate.' },
            confidence: { type: 'number', description: 'Evidence score of the best passage, 0-1.' },
            provider: { type: 'string', enum: ['bedrock', 'anthropic', 'extractive', 'none'] },
            cached: { type: 'boolean' }, latencyMs: { type: 'integer' }, snapshotId: { type: ['integer', 'null'] }, configVersion: { type: 'integer' },
            usage: { type: 'object', properties: { tokensIn: { type: 'integer' }, tokensOut: { type: 'integer' }, costInr: { type: 'number' } } },
          },
        },
        Citation: { type: 'object', properties: { n: { type: 'integer' }, title: { type: 'string' }, url: { type: 'string' }, link: { type: 'string', description: 'Deep link to the cited passage (text fragment).' }, section: { type: 'string' }, snippet: { type: 'string' }, updated: { type: ['string', 'null'], description: 'Sitemap lastmod (YYYY-MM-DD).' }, checked: { type: ['string', 'null'], description: 'Date the crawler last verified the page.' }, stale: { type: 'boolean' } } },
        SearchResult: { type: 'object', properties: { title: { type: 'string' }, url: { type: 'string' }, section: { type: 'string' }, snippet: { type: 'string' }, score: { type: 'number' }, updated: { type: ['string', 'null'] } } },
        Error: { type: 'object', properties: { error: { type: 'string' }, message: { type: 'string' }, retryAfter: { type: 'integer' } } },
      },
    },
  };
}
