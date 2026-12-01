// Scans src/server/routes/*.ts for route chains and checks the AGENTS.md guard order:
// validator -> withViewer -> requireAuth -> requirePermission/membership -> withDb.
// Usage: node docs/audit/evidence/code/guard-order.mjs <repo root>
import fs from 'node:fs'; import path from 'node:path';
const root = process.argv[2] || '.';
const dir = path.join(root, 'src/server/routes');
const ORDER = ['validator', 'withViewer', 'requireAuth', 'requirePermission', 'withDb'];
const classify = a => {
  if (/^withViewer$/.test(a)) return 'withViewer';
  if (/^requireAuth$/.test(a)) return 'requireAuth';
  if (/^require(Permission|Membership)\b/.test(a)) return 'requirePermission';
  if (/^withDb$/.test(a)) return 'withDb';
  if (/^(noStore|requireWorkspaceRole|requireConversation|softLimit|rateLimit)/.test(a)) return null;
  if (/Body|Query|validator|Param|Form|Input|cursor|Schema/i.test(a)) return 'validator';
  return null;
};
let n = 0; const issues = [];
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.ts'))) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  const re = /\.(get|post|patch|put|delete)\(\s*(['"`])([^'"`]+)\2\s*,([\s\S]*?)(?=async\b|\(c\)\s*=>|\bc\s*=>|\n\s*\)\s*\n)/g;
  let m;
  while ((m = re.exec(src))) {
    n++;
    const line = src.slice(0, m.index).split('\n').length;
    const args = m[4].split(',').map(s => s.trim()).filter(Boolean).map(s => s.replace(/\(.*$/s, ''));
    const kinds = args.map(classify).filter(Boolean);
    const idx = kinds.map(k => ORDER.indexOf(k));
    const sorted = idx.every((v, i) => i === 0 || v >= idx[i - 1]);
    const lacks = ['withViewer', 'withDb'].filter(k => !kinds.includes(k));
    if (!sorted || lacks.length) issues.push(`${f}:${line} ${m[1].toUpperCase()} ${m[3]} [${args.join(', ')}]${sorted ? '' : ' OUT-OF-ORDER'}${lacks.length ? ' lacks ' + lacks.join('+') : ''}`);
  }
}
console.log(`routes scanned: ${n}`); console.log(issues.join('\n'));
