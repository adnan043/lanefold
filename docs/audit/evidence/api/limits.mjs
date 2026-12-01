// Rate limits and idempotency, each proved enforced or not. Uses its own users (api-r1..r6, member role) and a
// unique cf-connecting-ip per request. Usage: node limits.mjs [testName...]   Output: out/limits.json
import {Client, rawReq, db, saveJson, sleep, BASE_URL} from './lib.mjs';

const pick = process.argv.slice(2);
const out = {};
const pg = await db();
const sign = async n => new Client(n).signIn(`api-${n}@audit.example.com`);
const stamp = Date.now().toString(36);
const tally = rs => rs.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {});
const firstIndex = (rs, s) => rs.findIndex(r => r.status === s);
async function world(cl, tag) {
  const list = (await cl.req('GET', '/workspaces')).json?.items || [];
  let ws = list.find(w => w.role === 'owner');
  if (!ws) ws = (await cl.req('POST', '/workspaces', {name: `RL ${tag}`})).json.workspace;
  const boards = (await cl.req('GET', `/workspaces/${ws.id}/boards`)).json.items;
  let board = boards.at(-1)?.id;
  if (!board) board = (await cl.req('POST', `/workspaces/${ws.id}/boards`, {name: 'RL', lanes: ['a', 'b']})).json.board.id;
  const bd = (await cl.req('GET', `/boards/${board}`)).json;
  const lane = bd.lanes[0].id;
  let card = bd.cards?.[0]?.id ?? (await cl.req('POST', `/lanes/${lane}/cards`, {title: 'rl'})).json.items[0].id;
  const conv = ((await cl.req('GET', `/workspaces/${ws.id}/conversations`)).json.items || [])[0]?.id;
  return {ws: ws.id, board, lane, card, conv, lanes: bd.lanes.map(l => l.id)};
}
const T = {};

T.chatSequential = async () => {
  const c = await sign('r2'); const w = await world(c, 'r2');
  const rs = [];
  for (let i = 0; i < 25; i++) rs.push(await c.req('POST', `/conversations/${w.conv}/messages`, {body: `seq ${i}`, clientId: `seq-${stamp}-${i}`}));
  return {promised: '20/min, 300/h (chat.ts:61)', statuses: tally(rs), first429: firstIndex(rs, 429), retryAfter: rs.find(r => r.status === 429)?.headers.get('retry-after')};
};
T.chatParallel = async () => {
  const c = await sign('r3'); const w = await world(c, 'r3');
  const rs = await Promise.all(Array.from({length: 40}, (_, i) => c.req('POST', `/conversations/${w.conv}/messages`, {body: `par ${i}`, clientId: `par-${stamp}-${i}`})));
  const n = (await pg.query(`select count(*)::int n from messages where sender_id=(select id from users where email='api-r3@audit.example.com') and created_at > now() - interval '1 minute'`)).rows[0].n;
  return {promised: '20/min', sent: 40, statuses: tally(rs), storedLastMinute: n};
};
T.chatSameClientId = async () => {
  const c = await sign('r4'); const w = await world(c, 'r4');
  const id = `dup-${stamp}`;
  const seq1 = await c.req('POST', `/conversations/${w.conv}/messages`, {body: 'dup', clientId: id});
  const seq2 = await c.req('POST', `/conversations/${w.conv}/messages`, {body: 'dup changed', clientId: id});
  const id2 = `dupp-${stamp}`;
  const par = await Promise.all(Array.from({length: 8}, () => c.req('POST', `/conversations/${w.conv}/messages`, {body: 'dup par', clientId: id2})));
  const rows = (await pg.query('select client_id, count(*)::int n from messages where client_id = any($1) group by 1', [[id, id2]])).rows;
  // Another user reusing my key in the same conversation.
  return {sequential: [seq1.status, seq2.status, seq1.json?.message?.id === seq2.json?.message?.id], parallel: tally(par), stored: rows};
};
T.commentSequential = async () => {
  const c = await sign('r5'); const w = await world(c, 'r5');
  const rs = [];
  for (let i = 0; i < 24; i++) rs.push(await c.req('POST', `/cards/${w.card}/comments`, {body: `c ${i}`}));
  return {promised: '20/min (card-detail.ts:51)', statuses: tally(rs), first429: firstIndex(rs, 429)};
};
T.commentParallel = async () => {
  const c = await sign('r6'); const w = await world(c, 'r6');
  const rs = await Promise.all(Array.from({length: 40}, (_, i) => c.req('POST', `/cards/${w.card}/comments`, {body: `p ${i}`})));
  const n = (await pg.query(`select count(*)::int n from comments where author_id=(select id from users where email='api-r6@audit.example.com') and created_at > now() - interval '1 minute'`)).rows[0].n;
  return {promised: '20/min', sent: 40, statuses: tally(rs), storedLastMinute: n};
};
T.commentDoublePost = async () => {
  const c = await sign('r1'); const w = await world(c, 'r1');
  const body = `double ${stamp}`;
  const rs = await Promise.all([c.req('POST', `/cards/${w.card}/comments`, {body}), c.req('POST', `/cards/${w.card}/comments`, {body})]);
  const n = (await pg.query('select count(*)::int n from comments where body_md=$1', [body])).rows[0].n;
  return {statuses: tally(rs), stored: n, note: 'no idempotency key in commentBody (card-detail.ts:441)'};
};
T.searchLimit = async () => {
  const c = await sign('r1'); const w = await world(c, 'r1');
  const rs = await Promise.all(Array.from({length: 130}, (_, i) => c.req('GET', `/workspaces/${w.ws}/search?q=rl${i}`)));
  return {promised: '90/min (search.ts:29)', sent: 130, statuses: tally(rs)};
};
T.searchSequential = async () => {
  const c = await sign('r5'); const w = await world(c, 'r5');
  const rs = [];
  for (let i = 0; i < 95; i++) rs.push(await c.req('GET', `/workspaces/${w.ws}/search?q=sq${i}`));
  return {promised: '90/min', statuses: tally(rs), first429: firstIndex(rs, 429)};
};
T.boardCreateSequential = async () => {
  const c = await sign('r2'); const w = await world(c, 'r2');
  const rs = [];
  for (let i = 0; i < 23; i++) rs.push(await c.req('POST', `/workspaces/${w.ws}/boards`, {name: `B${i}`}));
  return {promised: '20/h per creator per workspace (boards.ts:59)', statuses: tally(rs), first429: firstIndex(rs, 429), bodies: [...new Set(rs.filter(r => r.status >= 400).map(r => r.json?.error))]};
};
T.boardCreateParallel = async () => {
  const c = await sign('r3'); const w = await world(c, 'r3');
  const rs = await Promise.all(Array.from({length: 30}, (_, i) => c.req('POST', `/workspaces/${w.ws}/boards`, {name: `P${i}`})));
  const n = (await pg.query(`select count(*)::int n from boards where workspace_id=$1 and created_at > now() - interval '1 hour'`, [w.ws])).rows[0].n;
  return {promised: '20/h', sent: 30, statuses: tally(rs), boardsLastHour: n, errors: [...new Set(rs.filter(r => r.status >= 400).map(r => r.json?.error))]};
};
T.workspaceCap = async () => {
  const c = await sign('r4');
  const rs = await Promise.all(Array.from({length: 15}, (_, i) => c.req('POST', '/workspaces', {name: `cap ${i}`})));
  const n = (await pg.query(`select count(*)::int n from workspaces where created_by=(select id from users where email='api-r4@audit.example.com') and archived_at is null`)).rows[0].n;
  return {promised: '10 owned (MAX_OWN_WORKSPACES)', sent: 15, statuses: tally(rs), owned: n};
};
T.joinBadTokens = async () => {
  const c = await sign('r1');
  const seq = [];
  for (let i = 0; i < 12; i++) seq.push(await c.req('POST', '/invites/accept', {token: `lj_${'A'.repeat(40)}${String(i).padStart(3, '0')}`}));
  const d = await sign('r3');
  const par = await Promise.all(Array.from({length: 40}, (_, i) => d.req('POST', '/invites/accept', {token: `iv_${'B'.repeat(40)}${String(i).padStart(3, '0')}`})));
  return {promised: '10 misses / 10 min per user (members.ts:1133)', sequential: tally(seq), first429: firstIndex(seq, 429), parallel40: tally(par)};
};
T.invitesCreate = async () => {
  const c = await sign('r1'); const w = await world(c, 'r1');
  const rs = [];
  for (let i = 0; i < 33; i++) rs.push(await c.req('POST', `/workspaces/${w.ws}/invites`, {}));
  return {promised: '30 links+invites/h per workspace (members.ts:71)', statuses: tally(rs), first429: firstIndex(rs, 429)};
};
T.invitesCreateParallel = async () => {
  const c = await sign('r2'); const w = await world(c, 'r2');
  const rs = await Promise.all(Array.from({length: 45}, () => c.req('POST', `/workspaces/${w.ws}/join-links`, {role: 'member', expiresInDays: 7, maxUses: 5})));
  const n = (await pg.query(`select (select count(*) from workspace_join_links where workspace_id=$1 and created_at > now() - interval '1 hour') + (select count(*) from workspace_invites where workspace_id=$1 and created_at > now() - interval '1 hour') n`, [w.ws])).rows[0].n;
  return {promised: '30/h', sent: 45, statuses: tally(rs), createdLastHour: Number(n)};
};
T.shareOps = async () => {
  const c = await sign('r3'); const w = await world(c, 'r3');
  const rs = await Promise.all(Array.from({length: 25}, () => c.req('POST', `/boards/${w.board}/share`, {})));
  return {promised: '10/h (board-share.ts:29)', sent: 25, statuses: tally(rs)};
};
T.publicTokenGuess = async () => {
  const ip = `10.99.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const rs = [];
  for (let i = 0; i < 40; i++) rs.push(await rawReq('GET', `/public/boards/${'Z'.repeat(42)}${i}A`, {headers: {'cf-connecting-ip': ip}}));
  return {statuses: tally(rs), first429: firstIndex(rs, 429)};
};
T.loginLimit = async () => {
  const ip = `10.98.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const csrf = await rawReq('GET', '/auth/csrf', {headers: {'cf-connecting-ip': ip}});
  const cookie = csrf.headers.getSetCookie().map(s => s.split(';')[0]).join('; ');
  const token = /site_csrf=([^;]+)/.exec(cookie)?.[1] || '';
  const rs = [];
  for (let i = 0; i < 15; i++) rs.push(await rawReq('POST', '/auth/login', {headers: {'cf-connecting-ip': ip, Origin: BASE_URL, Cookie: cookie, 'x-csrf-token': token, 'Content-Type': 'application/json'}, body: JSON.stringify({email: 'api-victim@audit.example.com', password: `wrong-${i}-xxxxxxxx`})}));
  return {statuses: tally(rs), first429: firstIndex(rs, 429)};
};
T.trelloChunkResend = async () => {
  const c = await sign('r4'); const w = await world(c, 'r4');
  const importId = `rl-${stamp}-imp`;
  const start = await c.req('POST', `/workspaces/${w.ws}/import/trello/start`, {importId, name: 'Imported', lanes: [{ext: 'l1', name: 'Todo'}], labels: [], totalCards: 2});
  const start2 = await c.req('POST', `/workspaces/${w.ws}/import/trello/start`, {importId, name: 'Imported', lanes: [{ext: 'l1', name: 'Todo'}], labels: [], totalCards: 2});
  const board = start.json?.boardId ?? start.json?.board?.id;
  const card = ext => ({ext, lane: 'l1', title: `t ${ext}`, desc: '', due: null, done: false, labels: [], checklists: [], comments: [], links: []});
  const chunk = {importId, cards: [card('c1'), card('c2')]};
  const a = await c.req('POST', `/boards/${board}/import/trello/cards`, chunk);
  const b = await c.req('POST', `/boards/${board}/import/trello/cards`, chunk);
  const par = await Promise.all(Array.from({length: 5}, () => c.req('POST', `/boards/${board}/import/trello/cards`, {importId, cards: [card('c3')]})));
  const n = board ? (await pg.query('select count(*)::int n from cards where board_id=$1', [board])).rows[0].n : null;
  return {start: [start.status, start2.status, start.json?.boardId === start2.json?.boardId || JSON.stringify(start.json).slice(0, 120)], chunk1: a.status, chunk1Again: b.status, parallelNewChunk: tally(par), cardsOnBoard: n, expected: 3};
};
T.bulkTwice = async () => {
  const c = await sign('r5'); const w = await world(c, 'r5');
  const extra = (await c.req('POST', `/lanes/${w.lane}/cards`, {title: 'bulk'})).json.items[0].id;
  const a = await c.req('POST', `/boards/${w.board}/cards/bulk`, {cardIds: [extra], action: 'archive'});
  const b = await c.req('POST', `/boards/${w.board}/cards/bulk`, {cardIds: [extra], action: 'archive'});
  const par = await Promise.all(Array.from({length: 5}, () => c.req('POST', `/boards/${w.board}/cards/bulk`, {cardIds: [extra], action: 'label_add', labelId: 999999})));
  return {archive1: a.status, archive2: b.status, second: b.json?.error ?? 'ok', parallel: tally(par)};
};
T.checkoutKey = async () => {
  const c = await sign('r6'); const w = await world(c, 'r6');
  const h = {headers: {'Idempotency-Key': `audit-key-${stamp}-0000`}};
  const a = await c.req('POST', `/workspaces/${w.ws}/billing/checkout`, {plan: 'pro'}, h);
  const b = await c.req('POST', `/workspaces/${w.ws}/billing/checkout`, {plan: 'pro'}, h);
  const g = await c.req('POST', '/checkout', {price: 'audit-price', idempotencyKey: `audit-key-${stamp}-0001`});
  return {workspaceCheckout: [a.status, a.json?.error, b.status, b.json?.error, a.json?.id === b.json?.id], genericCheckout: [g.status, g.json?.error]};
};
T.inviteEmailTwice = async () => {
  const c = await sign('r1'); const w = await world(c, 'r1');
  const inv = (await c.req('POST', `/workspaces/${w.ws}/invites`, {})).json;
  const id = inv.id ?? inv.invite?.id;
  const rs = await Promise.all(Array.from({length: 4}, () => c.req('POST', `/workspaces/${w.ws}/invites/${id}/email`, {email: `api-inv-${stamp}@audit.example.com`})));
  return {statuses: tally(rs), errors: rs.map(r => r.json?.error)};
};
T.laneCopyParallel = async () => {
  const c = await sign('r2'); const w = await world(c, 'r2');
  const rs = await Promise.all(Array.from({length: 40}, (_, i) => c.req('POST', `/lanes/${w.lane}/copy`, {name: `copy ${i}`})));
  return {promised: '30/h soft (lane-actions.ts:95)', sent: 40, statuses: tally(rs)};
};

for (const [name, fn] of Object.entries(T)) {
  if (pick.length && !pick.includes(name)) continue;
  try {
    out[name] = await fn();
  } catch (e) {
    out[name] = {error: String(e).slice(0, 300)};
  }
  console.log(name, JSON.stringify(out[name]));
  saveJson(pick.length ? `limits-${pick.join('_')}.json` : 'limits.json', out);
}
await pg.end();
