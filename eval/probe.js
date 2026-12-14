// Developer probe: node eval/probe.js "question" ["question 2" ...]  -> route, evidence and top passages
// Spend guard: this suite uses the free quote-only answerer unless you pass --model.
if (!process.argv.includes('--model')) process.env.LLM_PROVIDER = 'extractive';
process.env.SAATHI_NO_LOG = '1';
const { getDb, closeDb } = await import('../src/db.js');
const { buildIndex } = await import('../src/index/store.js');
const { retrieve } = await import('../src/index/retrieve.js');
const { answerTurn } = await import('../src/answer/engine.js');
getDb(); buildIndex();
for (const q of process.argv.slice(2)) {
  const r = await answerTurn({ question: q });
  const ret = await retrieve(q, {});
  console.log(`\n### ${q}\n  route=${r.route} abstained=${r.abstained} conf=${r.confidence} lang=${r.lang} terms=${[...ret.analysis.terms].map(([t, w]) => `${t}:${w.toFixed(1)}`).join(' ')}`);
  for (const x of ret.results.slice(0, 3)) console.log(`   ev=${x.evidence.toFixed(2)} cov=${x.coverage.toFixed(2)} | ${(x.chunk.heading || '').split(' > ').pop()} | ${x.chunk.text.replace(/\n/g, ' / ').slice(0, 110)}`);
  console.log('  => ' + r.answer.replace(/\n/g, ' / ').slice(0, 260));
}
closeDb(); process.exit(0);
