// Seeds realistic volume, set-based SQL. NEVER the user database.
//   AUDIT_DB=audit_scale  node --import $S/repo/tests/load/lib/ts-hook.mjs seed-volume.mjs scale
//   AUDIT_DB=audit_attack node --import $S/repo/tests/load/lib/ts-hook.mjs seed-volume.mjs api
// scale: 100 users, 20 workspaces, 50 boards (one of 20 lanes x 500 = 10k cards, the rest 10k), 20k comments,
//        100k messages (one channel 50k), 50k notifications (10k for the heavy user), 50k activity, 20k audit events.
// api:   the same shape at the same card volume but inside ONE workspace owned by dba-vol-0 (signs in), so the API can
//        be timed on the attack server: board "big" = 20 lanes x 500 cards; 49 other boards; 30k messages; 20k notifications.
import {q, mkUsers, log, end, DB} from './lib.mjs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {generateNKeysBetween} = await import(`${S}/repo/node_modules/fractional-indexing/src/index.js`);
const mode = process.argv[2];
if (!['scale', 'api'].includes(mode)) throw new Error('mode: scale | api');
if (mode === 'scale' && DB !== 'audit_scale') throw new Error('scale mode only on audit_scale');
const api = mode === 'api';
const t0 = Date.now();
const step = s => log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${s}`);

const U = api ? 30 : 100;
const users = await mkUsers(api ? 'dba-vol' : 'dba-scale', U);
const uid = users.map(u => u.id);
const heavy = uid[0];
await q(`INSERT INTO user_profiles (user_id, updated_at) SELECT unnest($1::int[]), now() ON CONFLICT DO NOTHING`, [uid]);
step('users');

const NWS = api ? 1 : 20;
const wsIds = (await q(`INSERT INTO workspaces (name, slug, plan, member_count, created_by, updated_at)
  SELECT 'vol ws '||g, 'vol-'||g||'-'||substr(md5(random()::text),1,8), 'team', 0, $1, now() FROM generate_series(1,$2) g RETURNING id`, [heavy, NWS])).map(r => r.id);
// members: heavy user owns all; every other user joins ~25% of workspaces (api: all 30 users in the one workspace)
await q(`INSERT INTO workspace_members (workspace_id, user_id, role, updated_at)
  SELECT w, u, CASE WHEN u = $3 THEN 'owner' ELSE 'member' END, now()
  FROM unnest($1::int[]) w, unnest($2::int[]) u WHERE u = $3 OR $4 OR random() < 0.25 ON CONFLICT DO NOTHING`, [wsIds, uid, heavy, api]);
await q(`UPDATE workspaces w SET member_count = (SELECT count(*) FROM workspace_members m WHERE m.workspace_id = w.id) WHERE id = ANY($1)`, [wsIds]);
step('workspaces');

// 50 boards: board 0 is "big" (20 lanes); the others 5 lanes.
const NB = 50;
const boards = (await q(`INSERT INTO boards (workspace_id, name, visibility, created_by, rev, updated_at)
  SELECT ($1::int[])[1 + (g % cardinality($1::int[]))], CASE WHEN g = 0 THEN 'big' ELSE 'vol board '||g END, 'workspace', $2, 1, now()
  FROM generate_series(0, $3 - 1) g ORDER BY g RETURNING id, workspace_id`, [wsIds, heavy, NB]));
const big = boards[0];
// heavy user has a seat on every board (my-day across 50 boards)
await q(`INSERT INTO board_members (board_id, user_id, workspace_id, role) SELECT b.id, $1, b.workspace_id, 'admin' FROM boards b WHERE b.id = ANY($2) ON CONFLICT DO NOTHING`,
  [heavy, boards.map(b => b.id)]);
const laneKeys20 = generateNKeysBetween(null, null, 20);
for (const b of boards) {
  const n = b.id === big.id ? 20 : 5;
  await q(`INSERT INTO lanes (board_id, workspace_id, name, position, updated_at) SELECT $1, $2, 'L'||k.i, k.key, now() FROM unnest($3::text[]) WITH ORDINALITY k(key, i)`,
    [b.id, b.workspace_id, laneKeys20.slice(0, n)]);
}
await q(`INSERT INTO labels (board_id, workspace_id, name, color_hex, updated_at) SELECT b.id, b.workspace_id, 'label '||g, '#336699', now() FROM boards b, generate_series(1,4) g WHERE b.id = ANY($1)`, [boards.map(b => b.id)]);
step('boards, lanes');

// cards: 500 per lane on the big board (10k), ~10k spread over the other 49 boards' lanes (≈41 per lane)
const cardKeys = generateNKeysBetween(null, null, 500);
for (const [filter, per] of [[`board_id = ${big.id}`, 500], [`board_id <> ${big.id} AND board_id = ANY('{${boards.map(b => b.id).join(',')}}'::int[])`, 41]]) {
  await q(`
    WITH l AS (SELECT id, board_id, workspace_id, row_number() OVER (PARTITION BY board_id ORDER BY position) - 1 AS li FROM lanes WHERE ${filter})
    INSERT INTO cards (board_id, lane_id, workspace_id, title, description_md, position, number, priority, due_date, created_by, updated_rev, updated_at, completed_at)
    SELECT l.board_id, l.id, l.workspace_id,
           'Card '||l.id||'-'||k.i||' '||(ARRAY['invoice','deploy','design','review','customer','bug','report','meeting'])[1 + (k.i % 8)],
           repeat('Some description text about the work. ', 1 + (k.i % 5)),
           k.key, l.li * 500 + k.i, (ARRAY['none','low','medium','high','urgent'])[1 + (k.i % 5)],
           CASE WHEN k.i % 4 = 0 THEN current_date + ((k.i % 60) - 20) END,
           ($2::int[])[1 + (k.i % cardinality($2::int[]))], 1, now(),
           CASE WHEN k.i % 10 = 0 THEN now() END
    FROM l, (SELECT key, i::int AS i FROM unnest(($1::text[])[1:${per}]) WITH ORDINALITY u(key, i)) k`, [cardKeys, uid]);
}
await q(`UPDATE lanes l SET card_count = c.n FROM (SELECT lane_id, count(*) n FROM cards WHERE archived_at IS NULL GROUP BY lane_id) c WHERE c.lane_id = l.id AND l.board_id = ANY($1)`, [boards.map(b => b.id)]);
await q(`UPDATE boards b SET next_card_number = coalesce((SELECT max(number) + 1 FROM cards c WHERE c.board_id = b.id), 1) WHERE id = ANY($1)`, [boards.map(b => b.id)]);
// assignments: heavy user on every 10th card of all boards (≈2k), others random
await q(`INSERT INTO card_members (card_id, user_id, workspace_id) SELECT id, $1, workspace_id FROM cards WHERE board_id = ANY($2) AND id % 10 = 0 ON CONFLICT DO NOTHING`, [heavy, boards.map(b => b.id)]);
await q(`INSERT INTO card_members (card_id, user_id, workspace_id) SELECT c.id, ($1::int[])[1 + (c.id % cardinality($1::int[]))], c.workspace_id FROM cards c WHERE board_id = ANY($2) ON CONFLICT DO NOTHING`, [uid, boards.map(b => b.id)]);
await q(`INSERT INTO card_labels (card_id, label_id) SELECT c.id, (SELECT l.id FROM labels l WHERE l.board_id = c.board_id ORDER BY l.id OFFSET (c.id % 4) LIMIT 1) FROM cards c WHERE c.board_id = ANY($1) ON CONFLICT DO NOTHING`, [boards.map(b => b.id)]);
step('cards');

// comments: 20k (one per card on average), counters kept
await q(`INSERT INTO comments (card_id, workspace_id, author_id, body_md, updated_at)
  SELECT c.id, c.workspace_id, ($1::int[])[1 + (c.id % cardinality($1::int[]))], 'A comment on this card', now() FROM cards c WHERE c.board_id = ANY($2)`, [uid, boards.map(b => b.id)]);
await q(`UPDATE cards c SET comment_count = 1 WHERE board_id = ANY($1)`, [boards.map(b => b.id)]);
step('comments');

// chat: a #general per workspace (everyone in it), DMs for the heavy user; messages
const NMSG = api ? 30000 : 100000;
const convs = (await q(`INSERT INTO conversations (workspace_id, kind, name, created_by, updated_at) SELECT w, 'channel', 'general', $2, now() FROM unnest($1::int[]) w RETURNING id, workspace_id`, [wsIds, heavy]));
await q(`INSERT INTO conversation_members (conversation_id, user_id, workspace_id) SELECT c.id, m.user_id, c.workspace_id FROM conversations c JOIN workspace_members m ON m.workspace_id = c.workspace_id WHERE c.id = ANY($1)`, [convs.map(c => c.id)]);
const main = convs[0];
// half of the messages in the first workspace's #general, the rest spread
await q(`INSERT INTO messages (conversation_id, workspace_id, seq, sender_id, body_md, client_id, created_at)
  SELECT $1::int, $2::int, g, ($3::int[])[1 + (g % cardinality($3::int[]))], 'message number '||g||' about the deploy', 'seed-'||($1::int)::text||'-'||g, now() - ((($4 / 2) - g) || ' seconds')::interval
  FROM generate_series(1, $4 / 2) g`, [main.id, main.workspace_id, uid, NMSG]);
if (convs.length > 1) {
  await q(`INSERT INTO messages (conversation_id, workspace_id, seq, sender_id, body_md, client_id, created_at)
    SELECT c.id, c.workspace_id, g, ($2::int[])[1 + (g % cardinality($2::int[]))], 'other message '||g, 'seed-'||c.id||'-'||g, now() - (g || ' seconds')::interval
    FROM unnest($1::int[]) cid JOIN conversations c ON c.id = cid, generate_series(1, ($3 / 2) / ${Math.max(1, convs.length - 1)}) g`, [convs.slice(1).map(c => c.id), uid, NMSG]);
} else {
  // api mode: 50 DMs of the heavy user, the rest of the messages there
  for (let i = 1; i <= Math.min(29, U - 1); i++) {
    const other = uid[i];
    const key = `${Math.min(heavy, other)}:${Math.max(heavy, other)}`;
    const [c] = await q(`INSERT INTO conversations (workspace_id, kind, dm_key, created_by, updated_at) VALUES ($1,'dm',$2,$3,now()) RETURNING id`, [main.workspace_id, key, heavy]);
    await q(`INSERT INTO conversation_members (conversation_id, user_id, workspace_id) VALUES ($1,$2,$4),($1,$3,$4)`, [c.id, heavy, other, main.workspace_id]);
    await q(`INSERT INTO messages (conversation_id, workspace_id, seq, sender_id, body_md, client_id) SELECT $1::int, $2::int, g, CASE WHEN g % 2 = 0 THEN $3::int ELSE $4::int END, 'dm '||g, 'seed-'||($1::int)::text||'-'||g FROM generate_series(1, $5) g`,
      [c.id, main.workspace_id, heavy, other, Math.floor(NMSG / 2 / 29)]);
  }
}
await q(`UPDATE conversations c SET last_seq = coalesce((SELECT max(seq) FROM messages m WHERE m.conversation_id = c.id), 0) WHERE workspace_id = ANY($1)`, [wsIds]);
step('chat');

// notifications: heavy user 10k (api: 20k), half read; the rest spread
const NN = api ? 20000 : 50000;
const heavyN = api ? 20000 : 10000;
await q(`INSERT INTO notifications (user_id, workspace_id, kind, actor_id, board_id, card_id, read_at, created_at)
  SELECT $1, b.workspace_id, 'comment', $4, b.id, NULL, CASE WHEN g % 2 = 0 THEN now() END, now() - (g || ' seconds')::interval
  FROM generate_series(1, $2) g, LATERAL (SELECT id, workspace_id FROM boards WHERE id = ($3::int[])[1 + (g % cardinality($3::int[]))]) b`, [heavy, heavyN, boards.map(b => b.id), uid[1]]);
if (NN > heavyN) {
  await q(`INSERT INTO notifications (user_id, workspace_id, kind, actor_id, read_at)
    SELECT ($1::int[])[2 + (g % (cardinality($1::int[]) - 1))], ($2::int[])[1 + (g % cardinality($2::int[]))], 'comment', ($1::int[])[1], CASE WHEN g % 3 = 0 THEN now() END
    FROM generate_series(1, $3) g`, [uid, wsIds, NN - heavyN]);
}
step('notifications');

// activity 50k (api 20k), audit events 20k
const NA = api ? 20000 : 50000;
await q(`INSERT INTO activity (workspace_id, board_id, card_id, actor_id, kind, meta)
  SELECT c.workspace_id, c.board_id, c.id, ($2::int[])[1 + (g % cardinality($2::int[]))], 'card.updated', '{"fields":["title"]}'::jsonb
  FROM generate_series(1, $1) g JOIN LATERAL (SELECT id, board_id, workspace_id FROM cards WHERE board_id = ANY($3) ORDER BY id OFFSET (g % 15000) LIMIT 1) c ON true`, [NA, uid, boards.map(b => b.id)]);
await q(`INSERT INTO audit_events (actor_user_id, action, target_type, target_id, meta) SELECT ($1::int[])[1 + (g % cardinality($1::int[]))], 'workspace.member.joined', 'workspace', ($2::int[])[1 + (g % cardinality($2::int[]))]::text, jsonb_build_object('workspaceId', ($2::int[])[1 + (g % cardinality($2::int[]))]) FROM generate_series(1, 20000) g`, [uid, wsIds]);
step('activity, audit');
await q('ANALYZE');
const counts = await q(`SELECT (SELECT count(*) FROM users) users, (SELECT count(*) FROM workspaces) ws, (SELECT count(*) FROM boards) boards, (SELECT count(*) FROM cards) cards,
  (SELECT count(*) FROM messages) messages, (SELECT count(*) FROM notifications) notifications, (SELECT count(*) FROM activity) activity, (SELECT count(*) FROM comments) comments`);
log(JSON.stringify({db: DB, heavyUser: heavy, heavyEmail: users[0].email, bigBoard: big.id, mainConversation: main.id, workspaces: wsIds.slice(0, 3), counts: counts[0]}));
await end();
