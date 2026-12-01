// Routes (src/server/routes/*.ts) that no integration test other than the authz matrix calls (approximate text match
// on the path with each :param as any segment). Usage: node untested-routes.mjs <repo root>
import fs from 'node:fs'; import path from 'node:path';
const root = process.argv[2] || '.';
const dir = path.join(root, 'src/server/routes');
const tdir = path.join(root, 'tests/integration');
const tests = fs.readdirSync(tdir).filter(f => f.endsWith('.ts') && f !== 'authz-matrix.test.ts').map(f => fs.readFileSync(path.join(tdir, f), 'utf8')).join('\n');
const mounts = {'checkout.ts': '/checkout', 'site.ts': '/site'};
const out = []; let n = 0;
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.ts'))) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  for (const m of src.matchAll(/\.(get|post|patch|put|delete)\(\s*['"`](\/[^'"`]*)['"`]/g)) {
    n++;
    const p = (mounts[f] && !m[2].startsWith(mounts[f]) ? mounts[f] + (m[2] === '/' ? '' : m[2]) : m[2]);
    const re = new RegExp(p.split('/').map(s => s.startsWith(':') ? "(\\$\\{[^}]+\\}|[^/'\"`?]+)" : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/') + "(['\"`?]|$)", 'm');
    const method = m[1].toUpperCase();
    if (!re.test(tests)) out.push(`${f} ${method} ${p}`);
  }
}
console.log(`routes: ${n}; not called by name in any integration test outside authz-matrix: ${out.length}\n${out.join('\n')}`);
