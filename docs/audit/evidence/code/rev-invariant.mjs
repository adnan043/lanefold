// Lists board-scoped route handlers that write board content without bumping boards.rev in the handler body.
// Heuristic (code trace aid, not proof): a route body that writes to a board-content model but has no bumpRev /
// "rev = rev + 1" / helper call known to bump. Usage: node rev-invariant.mjs <repo root>
import fs from 'node:fs'; import path from 'node:path';
const root = process.argv[2] || '.';
const dir = path.join(root, 'src/server/routes');
const MODELS = 'card|lane|label|cardLabel|cardMember|checklist|checklistItem|comment|commentReaction|attachment|cardLink|customFieldValue|customFieldOption|customField|board|boardMember|cardRecurrence|cardTemplate';
const write = new RegExp(`\\b(tx|db|c\\.var\\.db)\\.(${MODELS})\\.(create|createMany|createManyAndReturn|update|updateMany|delete|deleteMany|upsert)\\(`, 'g');
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.ts'))) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  const starts = [...src.matchAll(/\n\s*\.(get|post|patch|put|delete)\(\s*['"`]([^'"`]+)['"`]/g)];
  starts.forEach((m, i) => {
    const body = src.slice(m.index, starts[i + 1]?.index ?? src.length);
    const writes = [...body.matchAll(write)].map(w => `${w[2]}.${w[3]}`);
    if (!writes.length) return;
    const bumps = /bumpRev|rev = rev \+ 1|rev = b\.rev \+ 1|finish\(|atomically\(|bump\(/.test(body);
    if (!bumps) console.log(`${f}:${src.slice(0, m.index).split('\n').length + 1} ${m[1].toUpperCase()} ${m[2]} writes ${[...new Set(writes)].join(',')} — no rev bump in handler`);
  });
}
