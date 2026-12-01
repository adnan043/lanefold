// Renders out/matrix.jsonl as an endpoint x scenario table (observed status; * = differs from expected). -> out/matrix.md
import fs from 'node:fs';
const OUT = new URL('./out/', import.meta.url).pathname;
const rows = fs.readFileSync(OUT + 'matrix.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
const S = ['S1','S2','S3','S4','S5','S6','S7','S8','S9','S10']; const by = new Map();
for (const r of rows) { if (!by.has(r.route)) by.set(r.route, {}); by.get(r.route)[r.s] = r.got === r.exp ? String(r.got) : `${r.got}*`; }
let md = `| endpoint | ${S.join(' | ')} |\n|---|${S.map(() => '---').join('|')}|\n`;
for (const [k, v] of by) md += `| \`${k}\` | ${S.map(s => v[s] ?? '').join(' | ')} |\n`;
fs.writeFileSync(OUT + 'matrix.md', md); console.log(by.size, 'endpoints');
