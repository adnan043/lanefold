// Lane cap (MAX_CARDS_PER_LANE = 500) under concurrency: lane filled to 495 with VALID order keys, then 20 parallel
// single adds + 10 parallel moves into it. Expected: exactly 5 succeed, card_count = actual = 500.
import {q, mkUsers, client, race, log, end} from './lib.mjs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {generateNKeysBetween} = await import(`${S}/repo/node_modules/fractional-indexing/src/index.js`);
const tag = `l${Date.now().toString(36)}`;
const owner = (await mkUsers(`dba-${tag}-own`, 1))[0];
const oc = await client(owner.email);
const ws = (await oc.ok('POST', '/workspaces', {name: `${tag} cap`})).workspace.id;
await q(`UPDATE workspaces SET plan='pro' WHERE id=$1`, [ws]);
const board = (await oc.ok('POST', `/workspaces/${ws}/boards`, {name: 'cap', visibility: 'workspace', lanes: ['A', 'C']})).board.id;
const [A, C] = (await q('SELECT id FROM lanes WHERE board_id=$1 ORDER BY position', [board])).map(r => r.id);
await oc.ok('POST', `/lanes/${A}/cards`, {titles: Array.from({length: 10}, (_, i) => `m${i}`)});
const keys = generateNKeysBetween(null, null, 495);
await q(`WITH n AS (UPDATE boards SET next_card_number = next_card_number + 495 WHERE id=$1 RETURNING next_card_number - 495 AS first)
  INSERT INTO cards (board_id, lane_id, workspace_id, title, position, number, updated_at)
  SELECT $1, $2, $3, 'fill '||k.i, k.key, n.first + k.i - 1, now() FROM n, unnest($4::text[]) WITH ORDINALITY AS k(key, i)`, [board, C, ws, keys]);
await q('UPDATE lanes SET card_count = 495 WHERE id=$1', [C]);
const movers = (await q(`SELECT id FROM cards WHERE lane_id=$1 ORDER BY position`, [A])).map(r => r.id);
const {tally, res} = await race(30, i => i < 20 ? oc.req('POST', `/lanes/${C}/cards`, {titles: [`cap${i}`]}) : oc.req('POST', `/cards/${movers[i - 20]}/move`, {laneId: C, afterId: null}));
const codes = {}; for (const r of res) { const k = `${r.status}:${r.json?.code ?? ''}`; codes[k] = (codes[k] || 0) + 1; }
log(JSON.stringify({tally, codes, lanes: await q(`SELECT l.id, l.card_count, (SELECT count(*)::int FROM cards c WHERE c.lane_id=l.id AND c.archived_at IS NULL) actual FROM lanes l WHERE board_id=$1`, [board])}, null, 1));
await end();
