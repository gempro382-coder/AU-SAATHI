#!/usr/bin/env node
// Operator CLI:  node src/cli.js crawl [--limit N] [--force] | embed | status | rollback <snapshotId>
import { startCrawl, activateSnapshot, directoryTransport } from './crawl/pipeline.js';
import { getDb, getSetting, closeDb } from './db.js';

const [cmd, ...args] = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf('--' + n); return i < 0 ? undefined : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true); };

if (cmd === 'crawl') {
  // --from <dir> loads saved pages (manifest.json) instead of fetching the live site
  const from = flag('from');
  const { runId, promise } = startCrawl({ trigger: 'cli', actor: 'cli', limit: Number(flag('limit')) || 0, force: Boolean(flag('force')), transport: typeof from === 'string' ? directoryTransport(from) : undefined });
  console.log(`crawl run ${runId} started`);
  const { crawlStatus } = await import('./crawl/pipeline.js');
  const t = setInterval(() => { const s = crawlStatus(); if (s.running) console.log(`[${s.stage}] ${JSON.stringify(s.stats)}`); }, 15000);
  const r = await promise; clearInterval(t);
  console.log(JSON.stringify(r, null, 2));
} else if (cmd === 'embed') {
  const { embedMissing } = await import('./index/embed.js');
  console.log(await embedMissing({ onProgress: (d, n) => console.log(`embedded ${d}/${n}`) }));
} else if (cmd === 'status') {
  const db = getDb();
  console.log({ activeSnapshot: getSetting('active_snapshot'), lastSuccess: getSetting('last_successful_crawl'),
    urls: db.prepare('SELECT status, COUNT(*) n FROM urls GROUP BY status').all(),
    snapshots: db.prepare('SELECT id, created_at, pages, chunks, corpus_hash FROM snapshots ORDER BY id DESC').all() });
} else if (cmd === 'rollback') {
  console.log(activateSnapshot(Number(args[0]), 'cli'));
} else {
  console.log('usage: node src/cli.js crawl [--limit N] [--force] | embed | status | rollback <snapshotId>');
}
closeDb();
