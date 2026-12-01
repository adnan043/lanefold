-- EXPLAIN (ANALYZE, BUFFERS) of the hot query shapes on audit_scale (seed-volume.mjs scale). heavy user = 1, big board = 1.
\set u 1
\echo === Q1 board open: one lane window (x20 UNION ALL)
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT id, number, lane_id, title, position FROM cards WHERE workspace_id = (SELECT workspace_id FROM boards WHERE id=1) AND board_id = 1 AND lane_id = (SELECT min(id) FROM lanes WHERE board_id=1) AND archived_at IS NULL ORDER BY position COLLATE "C", id LIMIT 16;
\echo === Q2 changes since rev (cards by updated_rev)
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT id FROM cards WHERE workspace_id = (SELECT workspace_id FROM boards WHERE id=1) AND board_id = 1 AND updated_rev > 0 AND updated_rev <= 5 ORDER BY updated_rev LIMIT 201;
\echo === Q3 messages keyset (newest page, then deep page)
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT id, seq FROM messages WHERE conversation_id = 1 AND parent_id IS NULL ORDER BY seq DESC LIMIT 50;
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT id, seq FROM messages WHERE conversation_id = 1 AND parent_id IS NULL AND seq < 1000 ORDER BY seq DESC LIMIT 50;
\echo === Q4 chat pulse shape: my conversations with unread
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT c.id, c.last_seq, cm.last_read_seq FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id WHERE cm.user_id = 1 AND c.archived_at IS NULL ORDER BY c.updated_at DESC LIMIT 100;
\echo === Q5 notifications list (keyset, user)
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT id FROM notifications WHERE user_id = 1 ORDER BY id DESC LIMIT 30;
\echo === Q6 notifications unread count inner scan
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT count(*) FROM (SELECT n.id FROM notifications n WHERE n.user_id = 1 AND n.read_at IS NULL AND n.id > 0 ORDER BY n.id DESC LIMIT 500) t;
\echo === Q7 search ILIKE title (trigram) within a workspace
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT c.id FROM cards c WHERE c.workspace_id = 2 AND c.archived_at IS NULL AND (c.title ILIKE '%invoice%' OR c.description_md ILIKE '%invoice%') ORDER BY c.id DESC LIMIT 21;
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT c.id FROM cards c WHERE c.workspace_id = 2 AND c.archived_at IS NULL AND (c.title ILIKE '%zzqx%' OR c.description_md ILIKE '%zzqx%') ORDER BY c.id DESC LIMIT 21;
\echo === Q8 my-day: my assigned cards due soon across workspaces
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT c.id FROM card_members m JOIN cards c ON c.id = m.card_id WHERE m.user_id = 1 AND c.archived_at IS NULL AND c.completed_at IS NULL AND c.due_date <= current_date + 7 ORDER BY c.due_date, c.id LIMIT 201;
\echo === Q9 members list keyset
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT m.user_id, u.name FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = 1 AND m.user_id > 0 ORDER BY m.user_id LIMIT 51;
\echo === Q10 activity per board, newest
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT id FROM activity WHERE workspace_id = (SELECT workspace_id FROM boards WHERE id=1) AND board_id = 1 ORDER BY id DESC LIMIT 30;
\echo === Q11 retention-style deletes: old read notifications, idempotency keys, login attempts
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT id FROM notifications WHERE read_at < now() - interval '1 day' ORDER BY read_at LIMIT 1000;
\echo === Q12 account deletion trigger: cascade over user 1 (rolled back)
BEGIN; EXPLAIN (ANALYZE, COSTS OFF) DELETE FROM users WHERE id = 50; ROLLBACK;
