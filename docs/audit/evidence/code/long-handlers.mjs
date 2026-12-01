// Route handlers and top-level functions longer than N lines (default 120) in src/server and src/app.
// Usage: node long-handlers.mjs <repo root> [N]
import fs from 'node:fs'; import path from 'node:path';
const root = process.argv[2] || '.'; const N = Number(process.argv[3] || 120);
const walk = d => fs.readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [path.join(d, e.name)] : []);
const out = [];
for (const f of [...walk(path.join(root, 'src/server')), ...walk(path.join(root, 'src/app'))]) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  const starts = [];
  lines.forEach((l, i) => {
    let m;
    if ((m = l.match(/^\s*\.(get|post|patch|put|delete)\(\s*['"`]([^'"`]+)/))) starts.push([i, `${m[1].toUpperCase()} ${m[2]}`]);
    else if ((m = l.match(/^(?:export )?(?:async )?function\s+(\w+)/)) || (m = l.match(/^(?:export )?const (\w+) = (?:async )?\(/))) starts.push([i, m[1] + '()']);
    else if (/^(?:export )?(?:const|type|let|class|interface|\/\*\*)/.test(l) || /^\}\);?$/.test(l)) starts.push([i, null]);
  });
  starts.forEach(([i, name], k) => {
    if (!name) return;
    const end = starts[k + 1]?.[0] ?? lines.length;
    if (end - i > N) out.push([end - i, `${path.relative(root, f)}:${i + 1} ${name}`]);
  });
}
out.sort((a, b) => b[0] - a[0]).forEach(([n, s]) => console.log(`${String(n).padStart(4)} lines  ${s}`));
