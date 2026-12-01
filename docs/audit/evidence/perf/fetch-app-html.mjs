// Saves the signed-in /app board page HTML from the production preview (4396).
import {writeFileSync} from 'node:fs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
process.env.AUDIT_BASE ??= 'http://localhost:4396';
const {Client} = await import(`${S}/tools/client.mjs`);
const fx = JSON.parse((await import('node:fs')).readFileSync(new URL('./fixtures.json', import.meta.url)));
const c = await new Client().signIn('perf-owner@audit.example.com');
for (const [name, path] of [['app-board', `/app/w/${fx.workspaceId}/b/${fx.boardId}/`], ['app-home', '/app/'], ['dashboard-signed', '/dashboard/']]) {
  const r = await c.req('GET', process.env.AUDIT_BASE + path);
  writeFileSync(new URL(`./html/${name}.html`, import.meta.url), r.text);
  console.log(name, r.status, r.text.length, r.headers.get('cache-control'));
}
