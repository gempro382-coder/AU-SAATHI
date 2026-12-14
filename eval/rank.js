// Developer probe: node eval/rank.js "search query" ...  -> top 8 passages with scores (no answer, no model)
process.env.LLM_PROVIDER = 'extractive';
const { getDb, closeDb } = await import('../src/db.js');
const { buildIndex } = await import('../src/index/store.js');
const { retrieve } = await import('../src/index/retrieve.js');
getDb(); buildIndex();
for (const q of process.argv.slice(2)) {
  const r = await retrieve(q, { topK: 8 });
  console.log(`\n## ${q}  terms=${[...r.analysis.terms].map(([t, w]) => `${t}:${w.toFixed(1)}`).join(' ')}`);
  for (const x of r.results) console.log(`${x.score.toFixed(3)} ev=${x.evidence.toFixed(2)} cov=${x.coverage.toFixed(2)} ${x.chunk.kind} ${x.chunk.url.replace('https://www.au.bank.in', '')} | ${(x.chunk.heading || '').slice(-50)} | ${x.chunk.text.replace(/\s+/g, ' ').slice(0, 70)}`);
}
closeDb(); process.exit(0);
