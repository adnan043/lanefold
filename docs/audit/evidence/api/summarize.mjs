// Summarises out/results.jsonl: per-endpoint table, all 5xx (grouped by cause), format problems, leaks, IDOR hits,
// big responses, unenforced limits. Usage: node summarize.mjs > out/summary.md
import fs from 'node:fs';
import {OUT} from './lib.mjs';

const read = f => (fs.existsSync(`${OUT}/${f}`) ? fs.readFileSync(`${OUT}/${f}`, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const redo = read('results-destructive.jsonl');
const redone = new Set(redo.map(r => r.route));
const rows = [...read('results.jsonl').filter(r => !redone.has(r.route)), ...redo];
const by = new Map();
for (const r of rows) {
  if (!by.has(r.route)) by.set(r.route, {where: r.where, n: 0, s5: [], fmt: new Set(), leaks: new Set(), idor: [], big: [], limitItems: null, statuses: {}});
  const e = by.get(r.route);
  e.n++;
  e.statuses[r.status] = (e.statuses[r.status] || 0) + 1;
  if (r.status >= 500) e.s5.push(`${r.probe}${r.log ? ' [' + (r.log.find(l => l.includes('site-api')) || '').replace(/.*site-api [A-Z]+ \S+: /, '').replace(/".*/, '').slice(0, 60) + ']' : ''}`);
  for (const n of r.notes) {
    if (n === 'error-format' || n === '422-no-fields') e.fmt.add(`${n}@${r.status}:${r.probe}`);
    if (n.startsWith('emails') || n.startsWith('secret')) e.leaks.add(`${n} (${r.probe}, as ${r.as})`);
    if (n.startsWith('big')) e.big.push(`${n} ${r.probe}`);
  }
  if (r.probe.startsWith('idor') && r.status < 400) e.idor.push(`${r.probe}->${r.status}`);
  if (r.probe === 'q:limit=100000' && r.items !== undefined) e.limitItems = r.items;
}
const lines = ['| endpoint | where | probes | 5xx | notes |', '| --- | --- | --- | --- | --- |'];
const all5 = {};
for (const [route, e] of by) {
  const notes = [];
  if (e.fmt.size) notes.push(`format: ${[...e.fmt].slice(0, 3).join('; ')}${e.fmt.size > 3 ? ` (+${e.fmt.size - 3})` : ''}`);
  if (e.leaks.size) notes.push(`LEAK? ${[...e.leaks].slice(0, 2).join('; ')}`);
  if (e.idor.length) notes.push(`IDOR? ${e.idor.join(',')}`);
  if (e.big.length) notes.push(`big: ${e.big[0]}`);
  if (e.limitItems !== null) notes.push(`limit=100000 -> ${e.limitItems} items`);
  notes.push(Object.entries(e.statuses).map(([k, v]) => `${k}x${v}`).join(' '));
  const kinds = [...new Set(e.s5.map(s => s.replace(/^[^[]*/, '').trim() || 'no-log'))];
  for (const s of e.s5) (all5[s.replace(/^.*?\[/, '[') || s] ||= []).push(route);
  lines.push(`| \`${route}\` | ${e.where} | ${e.n} | ${e.s5.length ? `${e.s5.length}: ${[...new Set(e.s5.map(s => s.split(' ')[0]))].slice(0, 4).join(', ')} ${kinds.join(' ')}` : 0} | ${notes.join('; ').replace(/\|/g, '/')} |`);
}
console.log(lines.join('\n'));
console.log('\n## 5xx by probe kind\n');
const kinds = {};
for (const r of rows.filter(r => r.status >= 500)) {
  const k = r.probe.replace(/=.*/, '').replace(/:.*/, ':*');
  (kinds[k] ||= new Set()).add(r.route);
}
for (const [k, v] of Object.entries(kinds)) console.log(`- ${k}: ${v.size} routes`);
console.log(`\nTotal requests: ${rows.length}; routes: ${by.size}; 5xx: ${rows.filter(r => r.status >= 500).length}`);
