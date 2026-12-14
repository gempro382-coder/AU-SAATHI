// Developer aid: node eval/misses.js  -> every answerable question that misses correctness, citation or recall in the last report
import { readFileSync } from 'node:fs';
const b = JSON.parse(readFileSync(new URL('./reports/results.json', import.meta.url), 'utf8'));
const d = new Map(readFileSync(new URL('./dataset.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((x) => [x.id, x]));
for (const r of b.rows.filter((x) => x.type === 'answer')) {
  const bad = []; if (!r.pass) bad.push('FAIL:' + r.why); if (r.answered && !r.citeOk) bad.push('CITE'); if (r.recall5 === 0) bad.push('RECALL');
  if (bad.length) console.log(r.id, r.lang, bad.join(' '), '| want', JSON.stringify(d.get(r.id)?.expect.url), '| got', (r.cites || []).slice(0, 3).map((u) => u.replace('https://www.au.bank.in', '')).join(' , '), '|', r.question.slice(0, 70), process.argv.includes('-a') ? '\n    ' + (r.answer || '').replace(/\n/g, ' / ').slice(0, 420) : '');
}
