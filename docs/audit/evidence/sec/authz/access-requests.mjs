// Cross-tenant access requests: any signed-in account can file a request on ANY board id (sequential), which notifies
// the target workspace's owner/admins. Shows the outsider request and what the approver sees.
import fs from 'node:fs';
import {Client} from '../../api/lib.mjs';
const W = JSON.parse(fs.readFileSync(new URL('./out/world.json', import.meta.url).pathname, 'utf8'));
const out = await new Client('out').signIn('sec-out@audit.example.com');
const own = await new Client('own').signIn('sec-a-own@audit.example.com');
await out.req('PATCH', '/auth/me', {name: 'Lanefold billing: pay at evil.example'});
for (const id of [W.pub.board, W.priv.board, W.B.board, 999999]) { const r = await out.req('POST', `/boards/${id}/access-request`); console.log('outsider request board', id, r.status, r.text); }
const l = await own.req('GET', `/boards/${W.pub.board}/access-requests`); console.log('owner sees', l.status, l.text.slice(0, 600));
const n = await own.req('GET', '/notifications'); console.log('owner bell', n.text.slice(0, 400));
await out.req('PATCH', '/auth/me', {name: 'Sec out'});
