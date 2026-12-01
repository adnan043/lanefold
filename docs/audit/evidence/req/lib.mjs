// Shared helpers for the REQ (requirements & business logic) audit scripts.
// Run any script with: node docs/audit/evidence/req/<script>.mjs   (functional server http://localhost:4399, DB audit_live)
import {execFileSync} from 'node:child_process';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client} = await import(`${S}/tools/client.mjs`);
export {Client};
export const RUN = Date.now().toString(36);
const results = [];
/** Creates a verified user `req-<name>-<run>@audit.example.com` and returns a signed-in client with .id and .email. */
export async function user(name, admin = false) {
  const email = `req-${name}-${RUN}@audit.example.com`;
  const out = execFileSync('node', ['--import', `${S}/repo/tests/load/lib/ts-hook.mjs`, 'mkuser.mjs', email, `Req ${name}`, ...(admin ? ['admin'] : [])],
    {cwd: `${S}/tools`, env: {...process.env, AUDIT_DB: 'audit_live'}, encoding: 'utf8'});
  // A real sign-up gets the site's default role `member` (auth-settings defaultRole); mkuser does not, so add it here.
  execFileSync('docker', ['exec', 'lanefold-pg', 'psql', '-U', 'postgres', '-d', 'audit_live', '-c',
    `INSERT INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM users u, roles r WHERE u.email='${email}' AND r.slug='member' ON CONFLICT DO NOTHING`]);
  const c = await new Client().signIn(email);
  c.id = Number(out.trim().split('\n').pop()); c.email = email; c.name = name;
  return c;
}
/** psql against audit_live; returns trimmed stdout (-At). */
export function sql(q) {
  return execFileSync('docker', ['exec', 'lanefold-pg', 'psql', '-U', 'postgres', '-d', 'audit_live', '-At', '-c', q], {encoding: 'utf8'}).trim();
}
/** Records an expectation. `ok` true = behaves as the spec/rules say. */
export function expect(label, ok, observed) {
  results.push({label, ok: !!ok, observed});
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label} :: ${typeof observed === 'string' ? observed : JSON.stringify(observed)}`);
}
export const brief = r => `${r.status} ${r.json?.error ?? r.json?.code ?? ''} ${(r.text || '').slice(0, 160).replace(/\s+/g, ' ')}`;
export function done() {
  const bad = results.filter(r => !r.ok);
  console.log(`\n== ${results.length - bad.length}/${results.length} as specified; ${bad.length} deviations`);
  for (const b of bad) console.log(`  DEVIATION: ${b.label}`);
}
