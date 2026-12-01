// Write routes (POST/PUT/PATCH/DELETE) whose handler shows no read-only gate (readOnly / workspaceReadOnly /
// boardFor|laneFor|cardFor|cardCtx|viaCard with a write need / requireConversation('write'|'moderate') / readOnlyAnswer).
// Heuristic list for manual review. Usage: node readonly-scan.mjs <repo root>
import fs from 'node:fs'; import path from 'node:path';
const root = process.argv[2] || '.'; const dir = path.join(root, 'src/server/routes');
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.ts'))) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  const starts = [...src.matchAll(/\n\s*\.(get|post|patch|put|delete)\(\s*['"`]([^'"`]+)['"`]/g)];
  starts.forEach((m, i) => {
    if (m[1] === 'get') return;
    const body = src.slice(m.index, starts[i + 1]?.index ?? src.length);
    if (/readOnly|ReadOnly|read_only|'write'|'admin'|'moderate'|"write"|"admin"|gate\(|Gated|requireWorkspaceRole\(\s*["']admin|ownMessage|store\(/.test(body)) return;
    console.log(`${f}:${src.slice(0, m.index).split('\n').length + 1} ${m[1].toUpperCase()} ${m[2]}`);
  });
}
