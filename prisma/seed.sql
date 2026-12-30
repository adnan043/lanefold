-- prisma/seed.sql: made-up sample data. Never for a live database.
-- Where it is loaded: a review copy and a public preview of this site, the staging database
-- when the owner presses "Load sample data" (never their live one), and your own machine with
-- `npm run db:seed`. No users: people sign up. Safe to run twice, all or nothing.
--
-- What it adds: one sample workspace ("Example Co") with one PUBLIC read-only board, so the sample is
-- visible without an account at:
--   /b/lanefold-sample-board-read-only-preview-000/
-- The token is public on purpose (this file is in the repository); only its SHA-256 is stored, as for
-- every share link. Signed-in people never see this workspace: it has no members.
BEGIN;

-- Stop when real data is there: any workspace but the sample one means the app is in use.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "workspaces" WHERE "slug" <> 'example-co-sample') THEN
    RAISE EXCEPTION 'prisma/seed.sql is sample data and this database already has workspaces. Nothing was changed.';
  END IF;
END $$;

-- One chain: everything hangs off the workspace insert, so a second run (slug taken) inserts nothing.
WITH ws AS (
  INSERT INTO "workspaces" ("name", "slug", "updated_at")
  VALUES ('Example Co', 'example-co-sample', now())
  ON CONFLICT ("slug") DO NOTHING
  RETURNING "id"
), board AS (
  INSERT INTO "boards" ("workspace_id", "name", "visibility", "bg_color_1", "bg_color_2", "share_token_hash", "next_card_number", "rev", "updated_at")
  SELECT ws."id", 'Website launch', 'public', '#DCFCE7', '#E0E7FF',
         'bc7ae6f861212bfd9c9167d5b7b4468215c1be8ec05ca05d2634a187110a329c', 8, 1, now()
  FROM ws
  RETURNING "id", "workspace_id"
), lane AS (
  INSERT INTO "lanes" ("board_id", "workspace_id", "name", "position", "card_count", "updated_at")
  SELECT board."id", board."workspace_id", v.name, v.pos, v.n, now()
  FROM board, (VALUES ('To do', 'a0', 3), ('In progress', 'a1', 2), ('Review', 'a2', 1), ('Done', 'a3', 1)) AS v(name, pos, n)
  RETURNING "id", "name", "board_id", "workspace_id"
), label AS (
  INSERT INTO "labels" ("board_id", "workspace_id", "name", "color_hex", "updated_at")
  SELECT board."id", board."workspace_id", v.name, v.color, now()
  FROM board, (VALUES ('Design', '#7C3AED'), ('Content', '#2563EB'), ('Bug', '#DC2626')) AS v(name, color)
  RETURNING "id", "name"
), card AS (
  INSERT INTO "cards" ("board_id", "lane_id", "workspace_id", "title", "description_md", "position", "priority", "number", "completed_at", "updated_at")
  SELECT lane."board_id", lane."id", lane."workspace_id", c.title, c.body, c.pos, c.prio, c.num,
         CASE WHEN lane."name" = 'Done' THEN now() END, now()
  FROM lane
  JOIN (VALUES
    ('To do', 'Write the pricing page copy', E'Three plans, one flat price per workspace.\n\nKeep it short.', 'a0', 'medium', 1),
    ('To do', 'Pick the hero photo', '', 'a1', 'low', 2),
    ('To do', 'Set up the contact form', 'Send replies to hello@example.com.', 'a2', 'none', 3),
    ('In progress', 'Homepage layout', E'Mobile first.\n\nCheck it at 360px wide.', 'a0', 'high', 4),
    ('In progress', 'Fix the menu on small phones', 'The menu button overlaps the logo below 380px.', 'a1', 'high', 5),
    ('Review', 'About page draft', '', 'a0', 'medium', 6),
    ('Done', 'Choose the brand colours', '', 'a0', 'none', 7)
  ) AS c(lane, title, body, pos, prio, num) ON c.lane = lane."name"
  RETURNING "id", "title"
)
INSERT INTO "card_labels" ("card_id", "label_id")
SELECT card."id", label."id"
FROM card
JOIN (VALUES
  ('Write the pricing page copy', 'Content'),
  ('Pick the hero photo', 'Design'),
  ('Homepage layout', 'Design'),
  ('Fix the menu on small phones', 'Bug'),
  ('About page draft', 'Content'),
  ('Choose the brand colours', 'Design')
) AS v(title, label) ON v.title = card."title"
JOIN label ON label."name" = v.label
ON CONFLICT DO NOTHING;

-- A card link (docs/product/features/card-links.md): the menu fix relates to the homepage layout. Lower id first, as
-- the app stores a `relates` link; the pair key makes a second run add nothing.
INSERT INTO "card_links" ("workspace_id", "card_id", "linked_card_id", "kind")
SELECT a."workspace_id", LEAST(a."id", b."id"), GREATEST(a."id", b."id"), 'relates'
FROM "workspaces" w
JOIN "cards" a ON a."workspace_id" = w."id" AND a."title" = 'Homepage layout'
JOIN "cards" b ON b."workspace_id" = w."id" AND b."title" = 'Fix the menu on small phones'
WHERE w."slug" = 'example-co-sample'
ON CONFLICT DO NOTHING;

-- Sub-cards (docs/product/features/sub-cards.md): "Homepage layout" holds three cards of the same board, one of them done
-- ("Choose the brand colours" is in Done), so its face shows 1/3. A second run sets the same parent again.
UPDATE "cards" c SET "parent_card_id" = p."id"
FROM "workspaces" w
JOIN "cards" p ON p."workspace_id" = w."id" AND p."title" = 'Homepage layout'
WHERE w."slug" = 'example-co-sample' AND c."workspace_id" = w."id" AND c."board_id" = p."board_id"
  AND c."title" IN ('Pick the hero photo', 'Fix the menu on small phones', 'Choose the brand colours');

-- Two buttons (docs/product/features/flows-expansion.md): a card button that starts work on a card (moves it to
-- "In progress", priority high) and a board button that marks every card in "Done" as done. One per name and board,
-- so a second run adds nothing.
INSERT INTO "flows" ("board_id", "workspace_id", "name", "trigger_kind", "enabled", "config", "updated_at")
SELECT b."id", b."workspace_id", v.name, v.kind, true,
       CASE v.kind
         WHEN 'card_button' THEN jsonb_build_object(
           'trigger', jsonb_build_object('kind', 'card_button'),
           'conditions', '[]'::jsonb,
           'actions', jsonb_build_array(jsonb_build_object('type', 'move', 'laneId', progress."id"), jsonb_build_object('type', 'set_priority', 'priority', 'high')))
         ELSE jsonb_build_object(
           'trigger', jsonb_build_object('kind', 'board_button', 'laneId', done."id"),
           'conditions', jsonb_build_array(jsonb_build_object('type', 'done', 'done', false)),
           'actions', jsonb_build_array(jsonb_build_object('type', 'complete', 'done', true)))
       END,
       now()
FROM "workspaces" w
JOIN "boards" b ON b."workspace_id" = w."id" AND b."name" = 'Website launch'
JOIN "lanes" progress ON progress."board_id" = b."id" AND progress."name" = 'In progress'
JOIN "lanes" done ON done."board_id" = b."id" AND done."name" = 'Done'
CROSS JOIN (VALUES ('Start work', 'card_button'), ('Mark the Done list done', 'board_button')) AS v(name, kind)
WHERE w."slug" = 'example-co-sample'
  AND NOT EXISTS (SELECT 1 FROM "flows" f WHERE f."board_id" = b."id" AND f."name" = v.name);

-- A board template with content (docs/product/features/board-templates.md): lists, labels, cards (one sub-card, one
-- checklist, due dates as days after the board is made) and a flow, named by position. No people. One per name, so a
-- second run adds nothing.
INSERT INTO "card_templates" ("workspace_id", "kind", "name", "payload")
SELECT w."id", 'board', 'Website launch', '{"kind":"board","version":2,"description":"How we launch a website: lists, labels, a launch checklist and a flow that completes finished cards.","lists":[{"name":"To do","color":null,"wipLimit":null},{"name":"In progress","color":"#0090FF","wipLimit":4},{"name":"Review","color":"#8E4EC6","wipLimit":null},{"name":"Done","color":"#30A46C","wipLimit":null}],"labels":[{"name":"Design","color":"#7C3AED"},{"name":"Content","color":"#2563EB"},{"name":"Bug","color":"#DC2626"}],"fields":[],"cards":[{"list":0,"title":"Write the pricing page copy","description":"Three plans, one flat price per workspace.","labels":[1],"priority":"medium","done":false,"cover":null,"parent":null,"dueInDays":7,"startInDays":null,"checklists":[],"fields":[]},{"list":1,"title":"Homepage layout","description":"Mobile first. Check it at 360px wide.","labels":[0],"priority":"high","done":false,"cover":"purple","parent":null,"dueInDays":5,"startInDays":null,"checklists":[{"title":"Launch checklist","items":[{"text":"Pick the hero photo","done":false},{"text":"Check the page on a small phone","done":false},{"text":"Ask for a review","done":false}]}],"fields":[]},{"list":0,"title":"Pick the hero photo","description":"","labels":[0],"priority":"low","done":false,"cover":null,"parent":1,"dueInDays":null,"startInDays":null,"checklists":[],"fields":[]},{"list":2,"title":"About page draft","description":"","labels":[1],"priority":"medium","done":false,"cover":null,"parent":null,"dueInDays":3,"startInDays":null,"checklists":[],"fields":[]},{"list":3,"title":"Choose the brand colours","description":"","labels":[0],"priority":"none","done":true,"cover":null,"parent":null,"dueInDays":null,"startInDays":null,"checklists":[],"fields":[]}],"flows":[{"name":"Done means complete","enabled":true,"config":{"trigger":{"kind":"card_moved","laneId":4},"conditions":[],"actions":[{"type":"complete","done":true}]}}]}'::jsonb
FROM "workspaces" w
WHERE w."slug" = 'example-co-sample'
  AND NOT EXISTS (SELECT 1 FROM "card_templates" t WHERE t."workspace_id" = w."id" AND t."kind" = 'board' AND t."name" = 'Website launch');

COMMIT;
