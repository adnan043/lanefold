-- DATA-1 repro (rolled back): a recurring card whose rule creator deleted their account. card_recurrences.created_by
-- has no FK, so it keeps the dead id; the recurring-cards job then writes activity.actor_id = that id -> FK violation.
BEGIN;
SELECT count(*) AS fk_on_card_recurrences_created_by FROM pg_constraint WHERE conrelid='card_recurrences'::regclass AND contype='f' AND conkey @> ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='card_recurrences'::regclass AND attname='created_by')];
INSERT INTO users (email, password_hash, name, updated_at) VALUES ('dba-recur-gone@audit.example.com','x','gone',now());
INSERT INTO card_recurrences (card_id, workspace_id, board_id, frequency, anchor_on, next_run_on, created_by)
  SELECT c.id, c.workspace_id, c.board_id, 'daily', current_date, current_date, (SELECT id FROM users WHERE email='dba-recur-gone@audit.example.com')
  FROM cards c WHERE c.archived_at IS NULL AND c.id NOT IN (SELECT card_id FROM card_recurrences) ORDER BY c.id DESC LIMIT 1;
DELETE FROM users WHERE email='dba-recur-gone@audit.example.com';
SELECT card_id, created_by, (SELECT count(*) FROM users u WHERE u.id = r.created_by) AS user_exists FROM card_recurrences r WHERE created_by NOT IN (SELECT id FROM users);
-- what recurring-cards.ts:150 does for that rule:
INSERT INTO activity (workspace_id, board_id, card_id, actor_id, kind) SELECT workspace_id, board_id, card_id, created_by, 'card.created' FROM card_recurrences WHERE created_by NOT IN (SELECT id FROM users) LIMIT 1;
ROLLBACK;
