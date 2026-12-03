-- Account deletion, third pass (audit DATA-2, REQ-2). lanefold_before_user_delete is replaced with two more refusals:
--   workspace_has_guests  a workspace where the person is the ONLY member but other people sit on its boards as guests
--                         (board_members who are not workspace members). It used to be deleted with the account, and
--                         the guests' cards and comments with it. Now refused: remove the guests from its boards first.
--   paying_subscription   a subscription the person bought (memberships.user_id) that still renews, for a workspace that
--                         is NOT deleted with the account (a shared workspace they administer, or one they left): it
--                         would keep charging their card after they are gone. Refused: cancel it first (at period end
--                         is enough: access_ends_at set). A solo paid workspace is still paid_workspace, checked first.
-- Order of the checks (the first one that applies is raised): last_workspace_owner, workspace_has_guests,
-- paid_workspace, paying_subscription. Everything else is unchanged from 20261130100000_account_deletion_solo_workspaces.
-- src/server/routes/account-preflight.ts mirrors these rules exactly; change both together.
BEGIN;

CREATE OR REPLACE FUNCTION lanefold_before_user_delete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  solo integer[];
  blocked integer;
  guested integer;
  paid integer;
  paying integer;
BEGIN
  -- Lock EVERY workspace they belong to (owned or not), in id order, before anything changes: two deletions in the
  -- same workspaces take the locks in the same order, so they queue instead of deadlocking on member_count.
  PERFORM 1 FROM "workspaces" w
   WHERE w.id IN (SELECT workspace_id FROM "workspace_members" WHERE user_id = OLD.id)
   ORDER BY w.id FOR UPDATE;

  -- Owner of a workspace with other members and no other owner: blocked (archived ones too).
  SELECT count(*) INTO blocked FROM "workspace_members" me
   WHERE me.user_id = OLD.id AND me.role = 'owner'
     AND EXISTS (SELECT 1 FROM "workspace_members" o WHERE o.workspace_id = me.workspace_id AND o.user_id <> OLD.id)
     AND NOT EXISTS (SELECT 1 FROM "workspace_members" o WHERE o.workspace_id = me.workspace_id AND o.role = 'owner' AND o.user_id <> OLD.id);
  IF blocked > 0 THEN
    RAISE EXCEPTION 'last_workspace_owner: make someone else an owner of % workspace(s) first', blocked USING ERRCODE = 'P0001';
  END IF;

  -- Workspaces where they are the only member: they go with the account, whatever they hold.
  SELECT coalesce(array_agg(me.workspace_id), ARRAY[]::integer[]) INTO solo FROM "workspace_members" me
   WHERE me.user_id = OLD.id
     AND NOT EXISTS (SELECT 1 FROM "workspace_members" o WHERE o.workspace_id = me.workspace_id AND o.user_id <> OLD.id);

  -- DATA-2: ... unless other people use its boards as guests: their work would go with it.
  SELECT count(*) INTO guested FROM "workspaces" w
   WHERE w.id = ANY(solo)
     AND EXISTS (SELECT 1 FROM "boards" b JOIN "board_members" bm ON bm.board_id = b.id
                  WHERE b.workspace_id = w.id AND bm.user_id <> OLD.id);
  IF guested > 0 THEN
    RAISE EXCEPTION 'workspace_has_guests: remove the guests from the boards of % workspace(s) first', guested USING ERRCODE = 'P0001';
  END IF;

  -- A paid one waits until its subscription no longer renews: refused while a subscription for it renews, or when
  -- nothing shows it was ever cancelled. Cancelled at period end (access_ends_at set, nothing renewing) = deletable.
  SELECT count(*) INTO paid FROM "workspaces" w
   WHERE w.id = ANY(solo) AND w.plan <> 'free'
     AND (EXISTS (SELECT 1 FROM "memberships" m WHERE m.workspace_id = w.id
                   AND m.status IN ('active', 'trialing', 'past_due') AND m.access_ends_at IS NULL)
          OR NOT EXISTS (SELECT 1 FROM "memberships" m WHERE m.workspace_id = w.id AND m.access_ends_at IS NOT NULL));
  IF paid > 0 THEN
    RAISE EXCEPTION 'paid_workspace: cancel the plan of % paid workspace(s) first', paid USING ERRCODE = 'P0001';
  END IF;

  -- REQ-2: any other subscription they pay for that still renews (a shared workspace's plan they bought).
  SELECT count(*) INTO paying FROM "memberships" m
   WHERE m.user_id = OLD.id AND m.status IN ('active', 'trialing', 'past_due') AND m.access_ends_at IS NULL;
  IF paying > 0 THEN
    RAISE EXCEPTION 'paying_subscription: cancel % plan(s) you pay for first', paying USING ERRCODE = 'P0001';
  END IF;

  IF cardinality(solo) > 0 THEN
    -- What hangs off the workspace without a foreign key to it, each through an index; then the workspace, which
    -- cascades to boards, lanes, cards and everything under them. Attachment, card cover and board background rows
    -- queue their files in file_deletions (triggers). Paid history (memberships, orders) stays.
    DELETE FROM "notifications" n WHERE n.workspace_id = ANY(solo) AND (
         n.board_id IN (SELECT b.id FROM "boards" b WHERE b.workspace_id = ANY(solo))
      OR n.card_id IN (SELECT c.id FROM "cards" c WHERE c.workspace_id = ANY(solo))
      OR n.conversation_id IN (SELECT v.id FROM "conversations" v WHERE v.workspace_id = ANY(solo)));
    DELETE FROM "saved_filters" WHERE board_id IN (SELECT b.id FROM "boards" b WHERE b.workspace_id = ANY(solo));
    DELETE FROM "conversations" WHERE workspace_id = ANY(solo);
    DELETE FROM "activity" WHERE workspace_id = ANY(solo);
    DELETE FROM "card_links" WHERE workspace_id = ANY(solo);
    DELETE FROM "attachments" WHERE workspace_id = ANY(solo);
    DELETE FROM "workspaces" WHERE id = ANY(solo);
  END IF;

  -- Their personal Inbox board(s), with cards, comments and files (the outbox trigger queues the files) and what
  -- hangs off them without a foreign key.
  DELETE FROM "conversations" WHERE board_id IN (SELECT id FROM "boards" WHERE inbox_of = OLD.id);
  DELETE FROM "activity" a WHERE a.board_id IN (SELECT id FROM "boards" WHERE inbox_of = OLD.id)
     OR a.card_id IN (SELECT c.id FROM "cards" c JOIN "boards" b ON b.id = c.board_id WHERE b.inbox_of = OLD.id);
  DELETE FROM "card_links" l WHERE l.card_id IN (SELECT c.id FROM "cards" c JOIN "boards" b ON b.id = c.board_id WHERE b.inbox_of = OLD.id)
     OR l.linked_card_id IN (SELECT c.id FROM "cards" c JOIN "boards" b ON b.id = c.board_id WHERE b.inbox_of = OLD.id);
  DELETE FROM "notifications" n WHERE n.board_id IN (SELECT id FROM "boards" WHERE inbox_of = OLD.id)
     OR n.card_id IN (SELECT c.id FROM "cards" c JOIN "boards" b ON b.id = c.board_id WHERE b.inbox_of = OLD.id);
  DELETE FROM "boards" WHERE inbox_of = OLD.id;

  -- A board invite link they made stops working with them (it is only valid while its maker may add people).
  UPDATE "boards" SET "invite_link_hash" = NULL, "invite_link_role" = NULL, "invite_link_by" = NULL WHERE "invite_link_by" = OLD.id;

  -- Seats: one less in every workspace they were in (before the cascade removes the rows).
  UPDATE "workspaces" w SET "member_count" = GREATEST(w."member_count" - 1, 0)
    FROM "workspace_members" m WHERE m.user_id = OLD.id AND m.workspace_id = w.id;

  -- Paid history stays; the person does not.
  UPDATE "orders" SET "email" = NULL WHERE "user_id" = OLD.id;
  UPDATE "memberships" SET "email" = NULL WHERE "user_id" = OLD.id;
  RETURN OLD;
END $$;

COMMIT;
