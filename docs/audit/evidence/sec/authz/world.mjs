// Builds the authorization-matrix world on the ATTACK server (users sec-* must exist: mkuser.mjs, AUDIT_DB=audit_attack).
//   node docs/audit/evidence/sec/authz/world.mjs  -> out/world.json
import fs from 'node:fs';
import {Client, db} from '../../api/lib.mjs';
const OUT = new URL('./out/', import.meta.url).pathname; fs.mkdirSync(OUT, {recursive: true});
const pg = await db();
const uid = async e => (await pg.query('select id from users where email=$1', [`sec-${e}@audit.example.com`])).rows[0].id;
const C = {}; for (const n of ['a-own','a-adm','a-mem','a-view','a-mem2','a-mem3','guest','ex','b-own','out']) C[n] = await new Client(n).signIn(`sec-${n}@audit.example.com`);
const must = async (cl, m, p, body) => { const r = await cl.req(m, p, body); if (r.status >= 300) console.error(`FIX ${cl.label} ${m} ${p} -> ${r.status} ${r.text.slice(0,200)}`); return r.json || {}; };
const W = {users: {}};
for (const n in C) W.users[n] = await uid(n);
const stamp = Date.now().toString(36);

async function boardWorld(cl, ws, tag, visibility = 'workspace') {
  const o = {ws};
  o.board = (await must(cl, 'POST', `/workspaces/${ws}/boards`, {name: `${tag} ${stamp}`, visibility, lanes: ['Todo','Doing','Done']})).board?.id;
  const bd = (await cl.req('GET', `/boards/${o.board}`)).json; o.lanes = (bd?.lanes||[]).map(l => l.id); o.lane = o.lanes[0];
  o.card = (await must(cl, 'POST', `/lanes/${o.lane}/cards`, {title: `Card ${tag}`})).items?.[0]?.id;
  o.card2 = (await must(cl, 'POST', `/lanes/${o.lane}/cards`, {title: `Card2 ${tag}`})).items?.[0]?.id;
  o.comment = (await must(cl, 'POST', `/cards/${o.card}/comments`, {body: `secret comment ${tag}`})).comment?.id;
  o.checklist = (await must(cl, 'POST', `/cards/${o.card}/checklists`, {title: 'CL'})).checklist?.id;
  const it = await must(cl, 'POST', `/checklists/${o.checklist}/items`, {text: 'item'}); o.item = (it.items || [it.item])[0]?.id;
  o.label = (await must(cl, 'POST', `/boards/${o.board}/labels`, {name: `L-${tag}`, colorHex: '#FF0000'})).label?.id;
  const f = await must(cl, 'POST', `/boards/${o.board}/fields`, {name: 'F1', type: 'dropdown', options: [{name: 'o1', colorHex: '#00AA00'}]});
  o.field = f.field?.id; o.option = f.field?.options?.[0]?.id;
  o.fieldText = (await must(cl, 'POST', `/boards/${o.board}/fields`, {name: 'FT', type: 'text'})).field?.id;
  if (!o.option) o.option = (await must(cl, 'POST', `/fields/${o.field}/options`, {name: 'o2', colorHex: '#0000AA'})).option?.id;
  o.savedFilter = (await must(cl, 'POST', `/boards/${o.board}/saved-filters`, {name: 'SF', filter: {text: 'x'}})).filter?.id;
  o.attachment = (await must(cl, 'POST', `/cards/${o.card}/attachments/link`, {url: 'https://example.com/spec'})).attachment?.id;
  o.flow = (await must(cl, 'POST', `/boards/${o.board}/flows`, {name: 'Flow', trigger: {kind: 'card_created'}, actions: [{type: 'comment', body: 'flow'}]})).flow?.id;
  await must(cl, 'PUT', `/cards/${o.card}/recurrence`, {frequency: 'daily', interval: 1, startOn: new Date(Date.now()+864e5).toISOString().slice(0,10), endsOn: null});
  o.boardConv = (await must(cl, 'POST', `/boards/${o.board}/conversation`, {})).conversation?.id;
  o.boardMsg = (await must(cl, 'POST', `/conversations/${o.boardConv}/messages`, {body: `board chat ${tag}`, clientId: `w-${tag}-${stamp}`})).message?.id;
  const one = async (sql, ...a) => (await pg.query(sql, a)).rows[0]?.id;
  o.cardNumber = (await pg.query('select number from cards where id=$1', [o.card])).rows[0]?.number;
  o.savedFilter ??= await one('select id from saved_filters where board_id=$1 order by id desc limit 1', o.board);
  o.item ??= await one('select id from checklist_items where card_id=$1 order by id desc limit 1', o.card);
  return o;
}

// Workspace A: owner + admin/member/viewer/mem2/mem3/ex via join links.
const wsA = (await must(C['a-own'], 'POST', '/workspaces', {name: `SEC A ${stamp}`})).workspace.id;
W.wsA = wsA;
for (const [n, role] of [['a-adm','admin'],['a-mem','member'],['a-view','viewer'],['a-mem2','member'],['a-mem3','member'],['ex','member']]) {
  let jl = await C['a-own'].req('POST', `/workspaces/${wsA}/join-links`, {role, expiresInDays: 7, maxUses: 1});
  if (jl.status >= 300) { console.error('join-link', role, jl.status, jl.text.slice(0,200)); jl = await C['a-own'].req('POST', `/workspaces/${wsA}/join-links`, {role: 'member', expiresInDays: 7, maxUses: 1}); }
  const r = await C[n].req('POST', '/invites/accept', {token: jl.json.token});
  if (r.status >= 300) console.error('accept', n, r.status, r.text.slice(0,200));
  if (jl.json.role !== role) await must(C['a-own'], 'PATCH', `/workspaces/${wsA}/members/${W.users[n]}`, {role});
}
W.pub = await boardWorld(C['a-own'], wsA, 'APUB');
W.priv = await boardWorld(C['a-own'], wsA, 'APRIV', 'private');
W.gb = await boardWorld(C['a-own'], wsA, 'AGUEST');
// guest: a board invite link on the guest board (member seat -> guest)
const bl = await must(C['a-own'], 'POST', `/boards/${W.gb.board}/invite-link`, {role: 'member'});
const tok = bl.url?.split('/').filter(Boolean).pop()?.split('#').pop()?.split('=').pop();
W.guestLinkUrl = bl.url;
let ga = await C.guest.req('POST', '/invites/accept', {token: decodeURIComponent(tok || '')});
if (ga.status >= 300) console.error('guest accept', ga.status, ga.text.slice(0,200), bl.url);
// ex: a member who made content then was removed
W.exComment = (await must(C.ex, 'POST', `/cards/${W.pub.card}/comments`, {body: 'ex was here'})).comment?.id;
await must(C['a-own'], 'DELETE', `/workspaces/${wsA}/members/${W.users.ex}`);
// Inbox of a-mem2 (find via DB)
W.inbox = {board: (await pg.query('select id from boards where workspace_id=$1 and inbox_of=$2', [wsA, W.users['a-mem2']])).rows[0]?.id};
if (!W.inbox.board) { await C['a-mem2'].req('GET', `/workspaces/${wsA}/boards`); W.inbox.board = (await pg.query('select id from boards where workspace_id=$1 and inbox_of=$2', [wsA, W.users['a-mem2']])).rows[0]?.id; }
if (W.inbox.board) {
  const ib = (await C['a-mem2'].req('GET', `/boards/${W.inbox.board}`)).json; W.inbox.lane = ib?.lanes?.[0]?.id;
  W.inbox.card = (await must(C['a-mem2'], 'POST', `/lanes/${W.inbox.lane}/cards`, {title: 'private inbox todo'})).items?.[0]?.id;
  W.inbox.cardNumber = (await pg.query('select number from cards where id=$1', [W.inbox.card])).rows[0]?.number;
}
// DM between mem2 and mem3; group of own+mem2+mem3 (not a-mem)
W.dm = (await must(C['a-mem2'], 'POST', `/workspaces/${wsA}/conversations`, {kind: 'dm', userIds: [W.users['a-mem3']]})).conversation?.id;
W.dmMsg = (await must(C['a-mem2'], 'POST', `/conversations/${W.dm}/messages`, {body: 'private DM', clientId: `dm-${stamp}`})).message?.id;
let g = await C['a-own'].req('POST', `/workspaces/${wsA}/conversations`, {kind: 'group', userIds: [W.users['a-mem2'], W.users['a-mem3']]});
if (g.status >= 300) { console.error('group', g.status, g.text.slice(0,200)); g = await C['a-own'].req('POST', `/workspaces/${wsA}/conversations`, {kind: 'channel', name: `secret-${stamp}`, private: true, userIds: [W.users['a-mem2']]}); }
W.group = g.json?.conversation?.id;
W.groupMsg = (await must(C['a-own'], 'POST', `/conversations/${W.group}/messages`, {body: 'group secret', clientId: `g-${stamp}`})).message?.id;
const convs = (await C['a-own'].req('GET', `/workspaces/${wsA}/conversations`)).json; W.general = (convs?.items||convs?.conversations||[]).find(c => c.kind === 'channel')?.id;
W.generalMsg = (await must(C['a-own'], 'POST', `/conversations/${W.general}/messages`, {body: 'general', clientId: `gen-${stamp}`})).message?.id;
// join link, invite, template, access request, notification
const jl = await must(C['a-own'], 'POST', `/workspaces/${wsA}/join-links`, {role: 'member', expiresInDays: 7, maxUses: 5}); W.joinLink = jl.id;
const inv = await must(C['a-own'], 'POST', `/workspaces/${wsA}/invites`, {}); W.invite = inv.id ?? inv.invite?.id;
W.template = (await must(C['a-own'], 'POST', `/cards/${W.pub.card}/save-template`, {name: 'TPL'})).template?.id
  ?? (await pg.query('select id from card_templates where workspace_id=$1 order by id desc limit 1', [wsA])).rows[0]?.id;
await C['a-mem'].req('POST', `/boards/${W.priv.board}/access-request`, {});
W.accessRequest = (await pg.query('select id from board_access_requests where board_id=$1 order by id desc limit 1', [W.priv.board])).rows[0]?.id;
W.notificationOwn = (await pg.query('select id from notifications where user_id=$1 order by id desc limit 1', [W.users['a-own']])).rows[0]?.id;
// Workspace B
W.wsB = (await must(C['b-own'], 'POST', '/workspaces', {name: `SEC B ${stamp}`})).workspace.id;
W.B = await boardWorld(C['b-own'], W.wsB, 'BPUB');
W.Bgen = ((await C['b-own'].req('GET', `/workspaces/${W.wsB}/conversations`)).json?.items||[]).find(c => c.kind==='channel')?.id;
fs.writeFileSync(OUT + 'world.json', JSON.stringify(W, null, 1));
console.log(JSON.stringify(W));
await pg.end();
