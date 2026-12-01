// PERF seed: a realistic board for timing. Everything through the API except chat messages and notifications (SQL:
// the API's per-sender send limits are 20/min, 300/h) and the plan bump (team, so member limits never block).
// Users perf-owner, perf-m1..m5 @audit.example.com must exist (mkuser.mjs).
//   AUDIT_BASE=http://localhost:4396 node seed.mjs   → writes fixtures.json next to this file
import {writeFileSync, readFileSync} from 'node:fs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client} = await import(`${S}/tools/client.mjs`);
const pg = (await import(`${S}/repo/node_modules/pg/lib/index.js`)).default;
const db = new pg.Client({connectionString: readFileSync(`${S}/.dbbase`, 'utf8').trim() + '/audit_live'});
await db.connect();

const owner = await new Client().signIn('perf-owner@audit.example.com');
const ws = (await owner.ok('POST', '/workspaces', {name: 'perf-ws'})).workspace.id;
await db.query(`UPDATE workspaces SET plan = 'team', member_limit = 500 WHERE id = $1`, [ws]);
const {board} = await owner.ok('POST', `/workspaces/${ws}/boards`, {name: 'perf-board', lanes: ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10']});
const full = await owner.ok('GET', `/boards/${board.id}`);
const lanes = full.lanes.map(l => l.id);
console.log('board', board.id, 'lanes', lanes.length);

const cardIds = [];
for (const laneId of lanes) {
  for (let made = 0; made < 100; made += 20) {
    const titles = Array.from({length: 20}, (_, k) => `Perf card ${laneId}-${made + k + 1} with a realistic length title`);
    await owner.ok('POST', `/lanes/${laneId}/cards`, {titles});
  }
}
const {rows: cr} = await db.query(`SELECT id FROM cards WHERE board_id = $1 ORDER BY id`, [board.id]);
cardIds.push(...cr.map(r => Number(r.id)));
console.log('cards', cardIds.length);

// 6 labels, each on a slice of cards.
const colors = ['#5B5BD6', '#E5484D', '#30A46C', '#F5A524', '#0090FF', '#8E4EC6'];
const labels = [];
for (let i = 0; i < 6; i++) labels.push((await owner.ok('POST', `/boards/${board.id}/labels`, {name: `perf-label-${i}`, colorHex: colors[i]})));
const labelIds = (await db.query(`SELECT id FROM labels WHERE board_id = $1 ORDER BY id`, [board.id])).rows.map(r => r.id);
const chunks = (a, n) => Array.from({length: Math.ceil(a.length / n)}, (_, i) => a.slice(i * n, i * n + n));
for (const [i, labelId] of labelIds.entries()) {
  const slice = cardIds.filter((_, k) => k % 3 === i % 3 || k % 6 === i);
  for (const ch of chunks(slice, 50)) await owner.ok('POST', `/boards/${board.id}/cards/bulk`, {cardIds: ch, action: 'label_add', labelId});
}
console.log('labels', labelIds.length);

// Members join with a link, then every card gets 1-2 assignees.
const {token} = await owner.ok('POST', `/workspaces/${ws}/join-links`, {role: 'member', expiresInDays: 1, maxUses: 20});
const members = [];
for (const u of ['m1', 'm2', 'm3', 'm4', 'm5']) {
  const c = await new Client().signIn(`perf-${u}@audit.example.com`);
  await c.ok('POST', '/invites/accept', {token});
  members.push(c);
}
const memberIds = (await db.query(`SELECT id FROM users WHERE email LIKE 'perf-%@audit.example.com' ORDER BY id`)).rows.map(r => r.id);
for (const [i, uid] of memberIds.entries()) {
  const slice = cardIds.filter((_, k) => k % memberIds.length === i || k % 7 === i);
  for (const ch of chunks(slice, 50)) await owner.ok('POST', `/boards/${board.id}/cards/bulk`, {cardIds: ch, action: 'assign', userId: uid});
}
for (const [i, ch] of chunks(cardIds.filter((_, k) => k % 4 === 0), 50).entries()) {
  await owner.ok('POST', `/boards/${board.id}/cards/bulk`, {cardIds: ch, action: 'set_due', dueDate: new Date(Date.now() + (i - 2) * 86400000).toISOString().slice(0, 10)});
}
console.log('members + due');

// Checklists on every 4th card (250), 4 items each.
let cl = 0;
for (const cardId of cardIds.filter((_, k) => k % 4 === 1)) {
  const r = await owner.ok('POST', `/cards/${cardId}/checklists`, {title: 'Steps'});
  const id = r.checklist?.id ?? r.id;
  await owner.ok('POST', `/checklists/${id}/items`, {texts: ['one', 'two', 'three', 'four']});
  cl++;
}
console.log('checklists', cl);

// Board chat with 2,000 messages (SQL, the same columns the send route writes) and the conversation's last_seq.
const conv = (await owner.ok('POST', `/boards/${board.id}/conversation`)).conversation.id;
await db.query(
  `INSERT INTO messages (conversation_id, workspace_id, seq, sender_id, body_md, client_id, kind, created_at)
   SELECT $1, $2, g, ($3::int[])[1 + (g % array_length($3::int[], 1))], 'perf message ' || g || ' lorem ipsum dolor sit amet, a line of chat text',
          'perf-' || g, 'user', now() - ((2000 - g) || ' seconds')::interval
   FROM generate_series(1, 2000) g`,
  [conv, ws, memberIds]
);
await db.query(`UPDATE conversations SET last_seq = 2000 WHERE id = $1`, [conv]);

// A workspace channel too (so the pulse covers >1 conversation), 300 notifications for the owner.
const ownerId = memberIds[0];
await db.query(
  `INSERT INTO notifications (user_id, workspace_id, kind, actor_id, board_id, card_id, read_at, created_at)
   SELECT $1, $2, (ARRAY['assigned','mentioned','comment','card_moved'])[1 + g % 4], $3, $4, ($5::int[])[1 + g % 1000],
          CASE WHEN g % 3 = 0 THEN now() END, now() - (g || ' minutes')::interval
   FROM generate_series(1, 300) g`,
  [ownerId, ws, memberIds[1], board.id, cardIds]
);
const fixtures = {workspaceId: ws, boardId: board.id, lanes, cardIds: [cardIds[0], cardIds[500], cardIds[999]], conversationId: conv, ownerId, memberIds};
writeFileSync(new URL('./fixtures.json', import.meta.url), JSON.stringify(fixtures, null, 1));
console.log(fixtures);
await db.end();
