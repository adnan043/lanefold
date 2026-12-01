// Lightweight unused-export finder (knip was not run: shared machine under 15% free memory).
// For every `export (async )?(function|const|class|type|interface|let) NAME` in src/{server,lib,app,portal},
// counts whole-word occurrences of NAME in other files under src/ and tests/. 0 = unused outside its file.
// Usage: node unused-exports.mjs <repo root>
import fs from 'node:fs'; import path from 'node:path';
const root = process.argv[2] || '.';
const walk = d => fs.readdirSync(d, {withFileTypes: true}).flatMap(e => {
  const p = path.join(d, e.name);
  if (e.isDirectory()) return ['generated', 'platform', 'node_modules'].includes(e.name) ? [] : walk(p);
  return /\.(ts|tsx|astro|mjs)$/.test(e.name) ? [p] : [];
});
const all = [...walk(path.join(root, 'src')), ...walk(path.join(root, 'tests')), ...walk(path.join(root, 'scripts'))];
const text = new Map(all.map(f => [f, fs.readFileSync(f, 'utf8')]));
const targets = all.filter(f => /src\/(server|lib|app|portal)\//.test(f));
const out = [];
for (const f of targets) {
  for (const m of text.get(f).matchAll(/^export (?:async )?(?:function|const|class|let|type|interface) (\w+)/gm)) {
    const name = m[1]; const re = new RegExp(`\\b${name}\\b`);
    let used = false, usedInTestsOnly = true;
    for (const [g, t] of text) if (g !== f && re.test(t)) { used = true; if (!g.includes('/tests/')) usedInTestsOnly = false; }
    const own = (text.get(f).match(new RegExp(`\\b${name}\\b`, 'g')) || []).length;
    if (!used) out.push(`UNUSED  ${path.relative(root, f)}  ${name}  (own-file refs ${own})`);
    else if (usedInTestsOnly && own <= 1) out.push(`TESTS-ONLY ${path.relative(root, f)}  ${name}`);
  }
}
console.log(out.sort().join('\n')); console.error(`${out.length} entries`);
