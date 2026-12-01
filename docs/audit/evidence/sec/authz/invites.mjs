// Invite/join-link abuse: email-bound invite used by another account, single-use invite reuse, maxUses race, revoked link.
import fs from 'node:fs';
import {Client} from '../../api/lib.mjs';
const W = JSON.parse(fs.readFileSync(new URL('./out/world.json', import.meta.url).pathname, 'utf8'));
const own = await new Client('own').signIn('sec-a-own@audit.example.com');
const out = await new Client('out').signIn('sec-out@audit.example.com');
const bown = await new Client('bown').signIn('sec-b-own@audit.example.com');
const p = (l, r) => console.log(l.padEnd(52), r.status, r.text.slice(0, 160));
const inv = await own.req('POST', `/workspaces/${W.wsA}/invites`, {role: 'member', expiresInDays: 7, email: 'sec-someone-else@audit.example.com', sendEmail: false});
p('owner: invite bound to someone-else', inv);
p('outsider accepts invite bound to another email', await out.req('POST', '/invites/accept', {token: inv.json?.token}));
const free = await own.req('POST', `/workspaces/${W.wsA}/invites`, {role: 'viewer', expiresInDays: 7});
p('owner: unbound single-use invite', free);
p('outsider accepts', await out.req('POST', '/invites/accept', {token: free.json?.token}));
p('B owner reuses same invite', await bown.req('POST', '/invites/accept', {token: free.json?.token}));
const jl = await own.req('POST', `/workspaces/${W.wsA}/join-links`, {role: 'viewer', expiresInDays: 1, maxUses: 1});
p('owner: join link maxUses 1', jl);
// both users are fresh to... b-own is not in A: race b-own vs a second outsider account
const x = await new Client('x').signIn('sec-guest@audit.example.com');
const rs = await Promise.all([bown.req('POST', '/invites/accept', {token: jl.json.token}), x.req('POST', '/invites/accept', {token: jl.json.token})]);
rs.forEach((r, i) => p(`parallel accept #${i}`, r));
const jl2 = await own.req('POST', `/workspaces/${W.wsA}/join-links`, {role: 'viewer', expiresInDays: 1, maxUses: 5});
p('revoke link', await own.req('DELETE', `/workspaces/${W.wsA}/join-links/${jl2.json.id}`));
const y = await new Client('y').signIn('sec-ex@audit.example.com');
p('removed ex-member uses a link made AFTER removal (expected: allowed, deliberate re-invite?)', await y.req('POST', '/invites/accept', {token: jl2.json.token}));
p('token of wrong kind/garbage', await y.req('POST', '/invites/accept', {token: 'lj_' + 'A'.repeat(43)}));
// cleanup: remove b-own / guest / out if they joined
for (const u of ['b-own', 'guest', 'out']) await own.req('DELETE', `/workspaces/${W.wsA}/members/${W.users[u]}`);
