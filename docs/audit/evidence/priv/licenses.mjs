// Production dependency licenses: walks `npm ls --omit=dev --all --json` in the clean repo copy and reads each
// package.json's license. Flags copyleft and unknown. node licenses.mjs [repoDir]
import {execFileSync} from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path';
const repo = process.argv[2] || '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/repo';
let raw; try { raw = execFileSync('npm', ['ls', '--omit=dev', '--all', '--json'], {cwd: repo, maxBuffer: 1 << 28}).toString(); } catch (e) { raw = e.stdout.toString(); }
const tree = JSON.parse(raw); const seen = new Map();
(function walk(deps) { for (const [name, d] of Object.entries(deps || {})) { const k = name + '@' + d.version; if (!seen.has(k) && d.version) { seen.set(k, {name, version: d.version, path: d.path}); } walk(d.dependencies); } })(tree.dependencies);
const rows = [];
for (const {name, version, path: p} of seen.values()) {
  const pj = p ? path.join(p, 'package.json') : path.join(repo, 'node_modules', name, 'package.json');
  let lic = 'UNKNOWN';
  try { const j = JSON.parse(fs.readFileSync(pj, 'utf8')); lic = typeof j.license === 'string' ? j.license : j.license?.type ?? (Array.isArray(j.licenses) ? j.licenses.map(l => l.type ?? l).join(' OR ') : 'UNKNOWN'); } catch { lic = 'NOT_INSTALLED'; }
  rows.push({name, version, lic});
}
const by = {}; for (const r of rows) by[r.lic] = (by[r.lic] || 0) + 1;
console.log(`${rows.length} production packages. By license:`); for (const [l, n] of Object.entries(by).sort((a, b) => b[1] - a[1])) console.log(`  ${n}\t${l}`);
const copyleft = /\b(A?GPL|LGPL|MPL|EPL|CDDL|EUPL|OSL|SSPL|CC-BY-SA|CPAL|BUSL|Commons Clause)/i;
const permissive = /^\(?(MIT|ISC|BSD-2-Clause|BSD-3-Clause|Apache-2\.0|0BSD|BlueOak-1\.0\.0|Unlicense|CC0-1\.0|CC-BY-4\.0|Python-2\.0|MIT-0|Zlib)( (OR|AND) (MIT|ISC|BSD-2-Clause|BSD-3-Clause|Apache-2\.0|0BSD|CC0-1\.0|Unlicense|MIT-0))*\)?$/;
console.log('\nFlagged (copyleft, unknown or non-standard):');
for (const r of rows) if (copyleft.test(r.lic) || !permissive.test(r.lic)) console.log(`  ${r.name}@${r.version}\t${r.lic}`);
