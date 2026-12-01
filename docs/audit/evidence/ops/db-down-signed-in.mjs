// OPS: a signed-in person's calls while the Site Database is down. Signs in on the attack server (:4398), then replays
// the same cookies against the DB-down copy (:4397, same JWT_SECRET). Run: node docs/audit/evidence/ops/db-down-signed-in.mjs <email>
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
process.env.AUDIT_BASE = 'http://localhost:4398';
const {Client} = await import(`${S}/tools/client.mjs`);
const c = await new Client().signIn(process.argv[2]);
const down = 'http://localhost:4397';
for (const [m, p, body] of [['GET', '/me'], ['GET', '/workspaces'], ['GET', '/chat/pulse'], ['GET', '/notifications/unread-count'], ['POST', '/workspaces', {name: 'x'}], ['POST', '/auth/refresh']]) {
  const t = Date.now();
  const r = await c.req(m, `${down}/site-api${p}`, body, {headers: {Origin: down}});
  console.log(`${m} ${p} -> ${r.status} ${Date.now() - t}ms ${r.text.slice(0, 120)}`);
}
