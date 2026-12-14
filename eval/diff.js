// Developer aid: node eval/diff.js <before.json>  -> questions whose pass/fail changed against eval/reports/results.json
import { readFileSync } from 'node:fs';
const a = JSON.parse(readFileSync(process.argv[2], 'utf8')); const b = JSON.parse(readFileSync(new URL('./reports/results.json', import.meta.url), 'utf8'));
const m = new Map(a.rows.map((r) => [r.id, r.pass]));
for (const r of b.rows) if (m.get(r.id) !== r.pass) console.log(r.pass ? 'GAINED' : 'LOST  ', r.id, r.question, '|', r.why || '', '|', (r.answer || '').replace(/\n/g, ' / ').slice(0, 200));
