// Creates a public share link for the perf board; prints the /b/<token>/ path (local audit data only).
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
process.env.AUDIT_BASE ??= 'http://localhost:4396';
const {Client} = await import(`${S}/tools/client.mjs`);
const fx = JSON.parse((await import('node:fs')).readFileSync(new URL('./fixtures.json', import.meta.url)));
const c = await new Client().signIn('perf-owner@audit.example.com');
const r = await c.req('POST', `/boards/${fx.boardId}/share`, {});
console.log(r.status, JSON.stringify(r.json).slice(0, 300));
