// Builds the fixtures the fuzz harness needs (users api-a/api-b/api-c/api-z/api-victim/api-admin must exist:
// see README in this folder). Writes out/fixtures.json. Re-runnable: it creates a fresh set each time.
import {Client, saveJson, db} from './lib.mjs';

const A = await new Client('A').signIn('api-a@audit.example.com');
const B = await new Client('B').signIn('api-b@audit.example.com');
const C = await new Client('C').signIn('api-c@audit.example.com');
const must = async (cl, m, p, body, want = [200, 201]) => {
  const r = await cl.req(m, p, body);
  if (!want.includes(r.status)) console.error(`fixture ${cl.label} ${m} ${p} -> ${r.status} ${r.text.slice(0, 300)}`);
  return r.json || {};
};
const stamp = Date.now().toString(36);
const pg = await db();
const uid = async email => (await pg.query('select id from users where email=$1', [email])).rows[0].id;
const f = {stamp};
f.userA = await uid('api-a@audit.example.com');
f.userB = await uid('api-b@audit.example.com');
f.userC = await uid('api-c@audit.example.com');
f.userZ = await uid('api-z@audit.example.com');
f.userVictim = await uid('api-victim@audit.example.com');
f.userAdmin = await uid('api-admin@audit.example.com');

async function world(cl, tag) {
  const o = {};
  let ws = (await must(cl, 'POST', '/workspaces', {name: `API ${tag} ${stamp}`})).workspace;
  if (!ws) ws = (await cl.req('GET', '/workspaces')).json.items.at(-1);
  o.ws = ws.id;
  o.board = (await must(cl, 'POST', `/workspaces/${o.ws}/boards`, {name: `Board ${tag}`, lanes: ['Todo', 'Doing', 'Done']})).board.id;
  o.privBoard = (await must(cl, 'POST', `/workspaces/${o.ws}/boards`, {name: `Private ${tag}`, visibility: 'private', lanes: ['P1']})).board.id;
  const bd = (await cl.req('GET', `/boards/${o.board}`)).json;
  o.lanes = (bd.lanes || []).map(l => l.id);
  o.lane = o.lanes[0];
  o.card = (await must(cl, 'POST', `/lanes/${o.lane}/cards`, {title: `Card ${tag}`})).items?.[0]?.id;
  o.card2 = (await must(cl, 'POST', `/lanes/${o.lane}/cards`, {title: `Card2 ${tag}`})).items?.[0]?.id;
  o.comment = (await must(cl, 'POST', `/cards/${o.card}/comments`, {body: `hello ${tag}`})).comment?.id;
  o.checklist = (await must(cl, 'POST', `/cards/${o.card}/checklists`, {title: 'CL'})).checklist?.id;
  const items = await must(cl, 'POST', `/checklists/${o.checklist}/items`, {text: 'item one'});
  o.item = (items.items || [items.item])[0]?.id;
  o.label = (await must(cl, 'POST', `/boards/${o.board}/labels`, {name: 'L1', colorHex: '#FF0000'})).label?.id;
  const fld = await must(cl, 'POST', `/boards/${o.board}/fields`, {name: 'F1', type: 'dropdown', options: [{name: 'opt1', colorHex: '#00AA00'}]});
  o.field = fld.field?.id;
  o.fieldText = (await must(cl, 'POST', `/boards/${o.board}/fields`, {name: 'FT', type: 'text'})).field?.id;
  const opt = await must(cl, 'POST', `/fields/${o.field}/options`, {name: 'opt2', colorHex: '#0000AA'});
  o.option = opt.option?.id ?? fld.field?.options?.[0]?.id;
  o.savedFilter = (await must(cl, 'POST', `/boards/${o.board}/saved-filters`, {name: 'SF', filter: {text: 'x'}})).filter?.id;
  o.template = (await must(cl, 'POST', `/cards/${o.card}/save-template`, {name: 'TPL'})).template?.id;
  o.attachment = (await must(cl, 'POST', `/cards/${o.card}/attachments/link`, {url: 'https://example.com/spec'})).attachment?.id;
  const convs = (await cl.req('GET', `/workspaces/${o.ws}/conversations`)).json;
  o.conversation = (convs?.items || convs?.conversations || [])[0]?.id;
  const msg = await must(cl, 'POST', `/conversations/${o.conversation}/messages`, {body: `msg ${tag}`, clientId: `fx-${tag}-${stamp}`});
  o.message = msg.message?.id;
  o.boardConv = (await must(cl, 'POST', `/boards/${o.board}/conversation`, {})).conversation?.id;
  const share = await must(cl, 'POST', `/boards/${o.board}/share`, {});
  o.shareToken = share.token || (share.url ? share.url.split('/b/')[1]?.replace(/\/$/, '') : undefined);
  const jl = await must(cl, 'POST', `/workspaces/${o.ws}/join-links`, {role: 'member', expiresInDays: 7, maxUses: 5});
  o.joinLink = jl.id;
  o.joinToken = jl.token;
  const inv = await must(cl, 'POST', `/workspaces/${o.ws}/invites`, {});
  o.invite = inv.id ?? inv.invite?.id;
  o.inviteToken = inv.token ?? inv.invite?.token;
  const bi = await must(cl, 'POST', `/boards/${o.board}/invites`, {email: `api-guest-${tag.toLowerCase()}@audit.example.com`, role: 'member'});
  o.boardInvite = bi.invite?.id ?? bi.id;
  const flow = await must(cl, 'POST', `/boards/${o.board}/flows`, {
    name: 'Flow1', trigger: {kind: 'card_created'}, actions: [{type: 'comment', body: 'flow'}],
  });
  o.flow = flow.flow?.id;
  return o;
}

f.A = await world(A, 'A');
f.B = await world(B, 'B');
// C joins A's workspace (a second member: DMs, mentions, member routes).
if (f.A.joinToken) {
  const r = await C.req('POST', '/invites/accept', {token: f.A.joinToken});
  if (r.status >= 300) console.error('C join', r.status, r.text.slice(0, 200));
}
const dm = await must(A, 'POST', `/workspaces/${f.A.ws}/conversations`, {kind: 'dm', userIds: [f.userC]});
f.A.dm = dm.conversation?.id;
// C writes a comment on A's card (C's own comment) and asks for access to A's private board.
f.A.commentC = (await must(C, 'POST', `/cards/${f.A.card}/comments`, {body: `hi @A`})).comment?.id;
const ar = await C.req('POST', `/boards/${f.A.privBoard}/access-request`, {});
f.A.accessRequest = (await pg.query('select id from board_access_requests where board_id=$1 order by id desc limit 1', [f.A.privBoard])).rows[0]?.id;
const notes = (await A.req('GET', '/notifications')).json;
f.A.notification = (notes?.items || [])[0]?.id ?? (await pg.query('select id from notifications where user_id=$1 order by id desc limit 1', [f.userA])).rows[0]?.id;
f.A.session = (await A.req('GET', '/auth/sessions')).json?.items?.[0]?.id;
f.A.upload = (await pg.query('select id from attachments where workspace_id=$1 order by id desc limit 1', [f.A.ws])).rows[0]?.id;
for (const w of [f.A, f.B]) {
  const one = async (sql, ...args) => (await pg.query(sql, args)).rows[0]?.id;
  w.savedFilter ??= await one('select id from saved_filters where board_id=$1 order by id desc limit 1', w.board);
  w.template ??= await one('select id from card_templates where workspace_id=$1 order by id desc limit 1', w.ws);
  w.boardInvite ??= await one('select id from workspace_invites where board_id=$1 order by id desc limit 1', w.board);
  w.item ??= await one('select id from checklist_items where workspace_id=$1 order by id desc limit 1', w.ws);
}
await pg.end();
saveJson('fixtures.json', f);
console.log(JSON.stringify(f, null, 1));
