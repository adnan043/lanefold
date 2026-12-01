// Step 1 of the erasure proof: give priv-del-<run> data in every feature, via the real API on the functional server.
// node erasure-populate.mjs <run>   (users made first with tools/mkuser.mjs)
import fs from 'node:fs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client} = await import(S + '/tools/client.mjs');
const run = process.argv[2];
const OWNER = `priv-owner-${run}@audit.example.com`, DEL = `priv-del-${run}@audit.example.com`;
const o = await new Client().signIn(OWNER), d = await new Client().signIn(DEL);
const log = [];
async function x(c, m, p, b) { const r = await c.req(m, p, b); log.push(`${r.status} ${m} ${p}`); if (r.status >= 300) log.push('   ' + r.text.slice(0, 200)); return r.json ?? {}; }
const me = await x(d, 'GET', '/auth/me'); const delId = me.user?.id ?? me.id;
const ome = await x(o, 'GET', '/auth/me'); const ownId = ome.user?.id ?? ome.id;
const ws = await x(o, 'POST', '/workspaces', {name: `Priv WS ${run}`}); const W = ws.id ?? ws.workspace?.id;
const inv = await x(o, 'POST', `/workspaces/${W}/invites`, {role: 'admin', email: DEL});
await x(d, 'POST', '/invites/accept', {token: inv.token});
// a pending invite to a NON-user address (only its hash is stored)
await x(o, 'POST', `/workspaces/${W}/invites`, {role: 'member', email: `priv-nonuser-${run}@audit.example.com`});
const b = await x(o, 'POST', `/workspaces/${W}/boards`, {name: 'Priv board'}); const B = b.id ?? b.board?.id;
const lane = await x(o, 'POST', `/boards/${B}/lanes`, {name: 'Todo'}); const L = lane.id ?? lane.lane?.id;
const card = await x(d, 'POST', `/lanes/${L}/cards`, {title: 'Card by victim (personal note: my phone 555-0100)'}); const C = card.id ?? card.card?.id;
await x(d, 'PUT', `/cards/${C}/members/${delId}`);
await x(d, 'PUT', `/cards/${C}/watch`);
const cm = await x(d, 'POST', `/cards/${C}/comments`, {body: 'Comment by victim mentioning owner', mentions: [ownId]}); const CM = cm.id ?? cm.comment?.id;
const ocm = await x(o, 'POST', `/cards/${C}/comments`, {body: 'Owner mentions victim', mentions: [delId]}); const OCM = ocm.id ?? ocm.comment?.id;
await x(d, 'PUT', `/comments/${OCM}/reactions`, {emoji: '👍'});
await x(d, 'PUT', `/boards/${B}/star`);
await x(d, 'POST', `/boards/${B}/saved-filters`, {name: 'My filter', filter: {q: 'x'}, scope: 'personal'});
await x(d, 'PUT', `/lanes/${L}/prefs`, {pinned: true, watching: true});
await x(d, 'PUT', `/cards/${C}/recurrence`, {frequency: 'weekly'});
await x(d, 'POST', `/cards/${C}/save-template`, {name: 'Victim template'});
await x(d, 'POST', `/boards/${B}/flows`, {name: 'Victim flow', trigger: {kind: 'card_added'}, actions: [{kind: 'add_label'}]});
await x(d, 'POST', `/workspaces/${W}/invites`, {role: 'member', email: `priv-invited-by-victim-${run}@audit.example.com`});
await x(d, 'POST', `/workspaces/${W}/join-links`, {role: 'member'});
const dm = await x(d, 'POST', `/workspaces/${W}/conversations`, {kind: 'dm', userIds: [ownId]}); const DM = dm.id ?? dm.conversation?.id;
const msg = await x(d, 'POST', `/conversations/${DM}/messages`, {body: 'Private DM from victim', clientId: `c${run}a`, mentions: [ownId]}); const MSG = msg.id ?? msg.message?.id;
const om = await x(o, 'POST', `/conversations/${DM}/messages`, {body: 'Owner reply @victim', clientId: `c${run}b`, mentions: [delId]}); const OM = om.id ?? om.message?.id;
await x(d, 'PUT', `/messages/${OM}/reactions`, {emoji: '👍'});
await x(d, 'PUT', `/conversations/${DM}/mute`);
await x(d, 'PATCH', '/notification-email', {mode: 'immediate'});
await x(d, 'PATCH', '/morning-digest', {hour: 8, tz: 'Europe/Berlin'});
await x(d, 'PATCH', '/preferences', {themeMode: 'dark', locale: 'de'});
// a private board where the victim requests access, a second workspace
const pb = await x(o, 'POST', `/workspaces/${W}/boards`, {name: 'Private board', visibility: 'private'}); const PB = pb.id ?? pb.board?.id;
await x(d, 'POST', `/boards/${PB}/access-request`, {});
await x(d, 'GET', `/boards/${B}/export.json`);
await x(d, 'POST', `/cards/${C}/attachments/link`, {url: 'https://example.com/victim-doc', name: 'victim link'});
await x(d, 'POST', `/cards/${C}/attachments/upload`, {name: 'victim.txt', size: 10, type: 'text/plain'});
const out = {run, delId, ownId, W, B, PB, L, C, CM, OCM, DM, MSG, OM, DEL, OWNER};
fs.writeFileSync(new URL(`./erasure-ids-${run}.json`, import.meta.url), JSON.stringify(out, null, 1));
console.log(log.join('\n')); console.log(JSON.stringify(out));
