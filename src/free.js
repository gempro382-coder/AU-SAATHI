// Starts the service in quote-only mode: no paid model calls, whatever .env says.
// Used for UI work and demos where spend must be zero:  node --import ./src/free.js src/server.js
process.env.LLM_PROVIDER = 'extractive';
