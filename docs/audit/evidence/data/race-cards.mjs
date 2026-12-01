// Race tests: card numbers, concurrent moves (ordering keys, lane counters), lane cap, chat client_id, chat rate limit.
// AUDIT_BASE=http://localhost:4398 node --import $S/repo/tests/load/lib/ts-hook.mjs race-cards.mjs
import {q, mkUsers, client, clients, race, log, end} from './lib.mjs';

const tag = `c${Date.now().toString(36)}`;
const N = 30;
const owner = (await mkUsers(`dba-${tag}-own`, 1))[0];
const people = await mkUsers(`dba-${tag}-m`, 10);
const oc = await client(owner.email);
const ws = (await oc.ok('POST', '/workspaces', {name: `${tag} cards`})).workspace.id;
await q(`UPDATE workspaces SET plan='pro' WHERE id=$1`, [ws]);
for (const p of people) await q(`INSERT INTO workspace_members (workspace_id,user_id,role,updated_at) VALUES ($1,$2,'member',now())`, [ws, p.id]);
await q('UPDATE workspaces SET member_count = member_count + $2 WHERE id=$1', [ws, people.length]);
const cs = await clients(people);
const board = (await oc.ok('POST', `/workspaces/${ws}/boards`, {name: 'race', visibility: 'workspace', lanes: ['A', 'B', 'C']})).board.id;
const lanes = (await q('SELECT id, name FROM lanes WHERE board_id=$1 ORDER BY position', [board]));
const [A, B, C] = lanes.map(l => l.id);
const out = {};
const drift = async () => q(`SELECT l.name, l.card_count, (SELECT count(*)::int FROM cards c WHERE c.lane_id=l.id AND c.archived_at IS NULL) actual FROM lanes l WHERE l.board_id=$1 ORDER BY l.position`, [board]);
const dupKeys = async lane => Number((await q(`SELECT count(*) n FROM (SELECT position FROM cards WHERE lane_id=$1 AND archived_at IS NULL GROUP BY position HAVING count(*)>1) d`, [lane]))[0].n);

// 1. Card numbers: 50 parallel adds (10 people x 5), each one card, into lane A.
{
  const {tally} = await race(50, i => cs[i % cs.length].req('POST', `/lanes/${A}/cards`, {titles: [`n${i}`]}));
  const [r] = await q(`SELECT count(*)::int n, count(DISTINCT number)::int d, min(number) lo, max(number) hi FROM cards WHERE board_id=$1`, [board]);
  out.cardNumbers50 = {tally, cards: r.n, distinctNumbers: r.d, min: r.lo, max: r.hi, next: (await q('SELECT next_card_number FROM boards WHERE id=$1', [board]))[0].next_card_number, dupPositionsLaneA: await dupKeys(A), lanes: await drift()};
}

// 2. 30 different cards moved from A to the TOP of B at once (afterId null).
{
  const ids = (await q(`SELECT id FROM cards WHERE lane_id=$1 ORDER BY position LIMIT $2`, [A, N])).map(r => r.id);
  const {tally} = await race(N, i => cs[i % cs.length].req('POST', `/cards/${ids[i]}/move`, {laneId: B, afterId: null}));
  out.moveManyToSameSpot = {tally, dupPositionsB: await dupKeys(B), lanes: await drift()};
}

// 3. 30 different cards moved inside B to just after the same card (all want the same gap).
{
  const ids = (await q(`SELECT id FROM cards WHERE lane_id=$1 ORDER BY position`, [B])).map(r => r.id);
  const anchor = ids[0];
  const movers = ids.slice(1, 1 + N);
  const {tally} = await race(movers.length, i => cs[i % cs.length].req('POST', `/cards/${movers[i]}/move`, {laneId: B, afterId: anchor}));
  out.moveIntoSameGap = {movers: movers.length, tally, dupPositionsB: await dupKeys(B), lanes: await drift()};
}

// 4. The SAME card moved to C by 30 requests at once (and back to A by 10 of them).
{
  const id = (await q(`SELECT id FROM cards WHERE lane_id=$1 ORDER BY position LIMIT 1`, [A]))[0].id;
  const {tally} = await race(N, i => cs[i % cs.length].req('POST', `/cards/${id}/move`, {laneId: i % 3 === 0 ? A : C, afterId: null}));
  out.sameCardManyMoves = {tally, lanes: await drift(), activityMoves: Number((await q(`SELECT count(*) n FROM activity WHERE card_id=$1 AND kind='card.moved'`, [id]))[0].n)};
}

// 5. Lane cap (500): fill C to 495 directly, then 20 parallel single adds and 10 parallel moves in.
{
  const have = (await drift()).find(l => l.name === 'C').actual;
  const fill = 495 - have;
  await q(`WITH n AS (UPDATE boards SET next_card_number = next_card_number + $3 WHERE id=$1 RETURNING next_card_number - $3 AS first)
    INSERT INTO cards (board_id, lane_id, workspace_id, title, position, number, updated_at)
    SELECT $1, $2, $4, 'fill '||g, 'z'||lpad(g::text, 6, '0'), n.first + g - 1, now() FROM n, generate_series(1, $3) g`, [board, C, fill, ws]);
  await q('UPDATE lanes SET card_count = card_count + $2 WHERE id=$1', [C, fill]);
  const movers = (await q(`SELECT id FROM cards WHERE lane_id=$1 ORDER BY position LIMIT 10`, [A])).map(r => r.id);
  const {tally} = await race(30, i => i < 20 ? cs[i % cs.length].req('POST', `/lanes/${C}/cards`, {titles: [`cap${i}`]}) : cs[i % cs.length].req('POST', `/cards/${movers[i - 20]}/move`, {laneId: C, afterId: null}));
  out.laneCap500 = {tally, lanes: await drift()};
}

// 6. Chat: the same client_id sent 30 times at once by one person.
{
  const conv = (await q(`SELECT id, last_seq FROM conversations WHERE workspace_id=$1 AND kind='channel' LIMIT 1`, [ws]))[0];
  const clientId = `same-${tag}`;
  const {tally} = await race(N, () => oc.req('POST', `/conversations/${conv.id}/messages`, {body: 'hello once', clientId}));
  const after = (await q(`SELECT last_seq FROM conversations WHERE id=$1`, [conv.id]))[0].last_seq;
  out.chatSameClientId = {tally, messages: Number((await q(`SELECT count(*) n FROM messages WHERE conversation_id=$1 AND client_id=$2`, [conv.id, clientId]))[0].n), lastSeqBefore: conv.last_seq, lastSeqAfter: after};
}

// 7. Chat send rate limit (20 per minute): 50 different messages at once from one fresh member.
{
  const conv = (await q(`SELECT id FROM conversations WHERE workspace_id=$1 AND kind='channel' LIMIT 1`, [ws]))[0];
  const u = cs[1];
  const {tally} = await race(50, i => u.req('POST', `/conversations/${conv.id}/messages`, {body: `burst ${i}`, clientId: `burst-${tag}-${i}`}));
  out.chatRateLimit20PerMin = {tally, stored: Number((await q(`SELECT count(*) n FROM messages WHERE conversation_id=$1 AND client_id LIKE $2`, [conv.id, `burst-${tag}-%`]))[0].n),
    gapsInSeq: Number((await q(`SELECT (max(seq)-min(seq)+1-count(*))::int n FROM messages WHERE conversation_id=$1`, [conv.id]))[0].n)};
}

out.finalLanes = await drift();
out.boardRevConsistent = (await q(`SELECT b.rev, (SELECT max(updated_rev) FROM cards WHERE board_id=b.id) maxcard FROM boards b WHERE id=$1`, [board]))[0];
log(JSON.stringify({ws, board, ...out}, null, 2));
await end();
