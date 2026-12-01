// Finds it()/test() blocks with no expect/assert/toThrow/rejects in their body (approximate: body = text to the next it()/test()/describe()).
// Usage: node assertionless-tests.mjs <repo root>
import fs from 'node:fs'; import path from 'node:path';
const root = process.argv[2] || '.';
const walk = d => fs.readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : /\.test\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []);
let total = 0; const bad = []; const trivial = [];
for (const f of walk(path.join(root, 'tests'))) {
  const src = fs.readFileSync(f, 'utf8');
  const starts = [...src.matchAll(/\n\s*(?:it|test)(?:\.each\([^)]*\))?\(\s*(['"`])(.*?)\1/g)];
  starts.forEach((m, i) => {
    total++;
    const body = src.slice(m.index, starts[i + 1]?.index ?? src.length);
    const line = src.slice(0, m.index).split('\n').length + 1;
    if (!/expect|assert|\bcheck[A-Z]\w*\(|\bexpect\w*\(/.test(body)) bad.push(`${path.relative(root, f)}:${line} ${m[2]}`);
    if (/expect\((true|1)\)\.toBe\((true|1)\)|expect\(true\)/.test(body)) trivial.push(`${path.relative(root, f)}:${line} ${m[2]}`);
  });
}
console.log(`tests scanned: ${total}\nno assertion (${bad.length}):\n${bad.join('\n')}\ntrivial expect(true) (${trivial.length}):\n${trivial.join('\n')}`);
