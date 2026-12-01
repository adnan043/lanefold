// Re-adds a-mem (member) and a-view (viewer) after the matrix made them leave; fresh checklist/field on the pub board.
import fs from 'node:fs';
import {Client} from '../../api/lib.mjs';
const F = new URL('./out/world.json', import.meta.url).pathname; const W = JSON.parse(fs.readFileSync(F, 'utf8'));
const own = await new Client('own').signIn('sec-a-own@audit.example.com');
for (const [n, role] of [['a-mem', 'member'], ['a-view', 'viewer']]) {
  const c = await new Client(n).signIn(`sec-${n}@audit.example.com`);
  const jl = await own.req('POST', `/workspaces/${W.wsA}/join-links`, {role, expiresInDays: 1, maxUses: 1});
  const r = await c.req('POST', '/invites/accept', {token: jl.json.token}); console.log(n, jl.status, r.status, r.text.slice(0, 120));
}
W.pub.checklist = (await own.req('POST', `/cards/${W.pub.card}/checklists`, {title: 'CL2'})).json?.checklist?.id;
const it = (await own.req('POST', `/checklists/${W.pub.checklist}/items`, {text: 'i'})).json; W.pub.item = (it.items || [it.item])[0]?.id;
const f = (await own.req('POST', `/boards/${W.pub.board}/fields`, {name: 'F2', type: 'dropdown', options: [{name: 'o', colorHex: '#00AA00'}]})).json;
W.pub.field = f.field?.id; W.pub.option = f.field?.options?.[0]?.id;
console.log(W.pub); fs.writeFileSync(F, JSON.stringify(W, null, 1));
