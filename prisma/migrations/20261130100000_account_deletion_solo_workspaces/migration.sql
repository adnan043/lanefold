-- Account deletion, second pass (audit REQ-1, REQ-2, DATA-1, DATA-7, PRIV-5, MAP-4, MAP-16).
--   1. The last user columns without a foreign key get one: personal rows CASCADE (lane_prefs, digests), authored or
--      "who did it" columns SET NULL (card_templates / card_recurrences / flows.created_by, boards.invite_link_by,
--      workspaces.archived_by). Each FK is added NOT VALID first (new rows are checked from here on), then the orphans
--      left by earlier deletions are cleaned, then it is validated.
--   2. lanefold_before_user_delete is replaced: a workspace whose ONLY member is the person being deleted goes with the
--      account WITH everything in it (boards, cards, chat, files: the file triggers queue the bytes in file_deletions),
--      instead of refusing with workspace_needs_action. A solo PAID workspace still blocks (paid_workspace) while its
--      subscription renews; once cancelled (access_ends_at set, nothing renewing) it is deleted like a free one.
--      The only owner of a workspace that has other members is still blocked (last_workspace_owner).
-- Safe for the previous code: the columns were already nullable and nothing reads a deleted user's id.
-- src/server/routes/account-preflight.ts mirrors these rules exactly; change both together.
BEGIN;

-- 1a. Foreign keys, NOT VALID (instant; enforced for new rows from now on).
ALTER TABLE "lane_prefs" ADD CONSTRAINT "lane_prefs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "digests" ADD CONSTRAINT "digests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "card_templates" ADD CONSTRAINT "card_templates_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "card_recurrences" ADD CONSTRAINT "card_recurrences_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "flows" ADD CONSTRAINT "flows_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "boards" ADD CONSTRAINT "boards_invite_link_by_fkey" FOREIGN KEY ("invite_link_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_archived_by_fkey" FOREIGN KEY ("archived_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

-- 1b. Orphans of accounts deleted before this migration.
DELETE FROM "lane_prefs" t WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u.id = t."user_id");
DELETE FROM "digests" t WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u.id = t."user_id");
UPDATE "card_templates" t SET "created_by" = NULL WHERE "created_by" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u.id = t."created_by");
UPDATE "card_recurrences" t SET "created_by" = NULL WHERE "created_by" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u.id = t."created_by");
UPDATE "flows" t SET "created_by" = NULL WHERE "created_by" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u.id = t."created_by");
-- A board invite link works only while its maker may still add people: a link whose maker is gone is switched off.
UPDATE "boards" t SET "invite_link_by" = NULL, "invite_link_hash" = NULL, "invite_link_role" = NULL
 WHERE "invite_link_by" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u.id = t."invite_link_by");
UPDATE "workspaces" t SET "archived_by" = NULL WHERE "archived_by" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u.id = t."archived_by");

-- 1c. Validate each one (a lighter lock than adding it validated).
ALTER TABLE "lane_prefs" VALIDATE CONSTRAINT "lane_prefs_user_id_fkey";
ALTER TABLE "digests" VALIDATE CONSTRAINT "digests_user_id_fkey";
ALTER TABLE "card_templates" VALIDATE CONSTRAINT "card_templates_created_by_fkey";
ALTER TABLE "card_recurrences" VALIDATE CONSTRAINT "card_recurrences_created_by_fkey";
ALTER TABLE "flows" VALIDATE CONSTRAINT "flows_created_by_fkey";
ALTER TABLE "boards" VALIDATE CONSTRAINT "boards_invite_link_by_fkey";
ALTER TABLE "workspaces" VALIDATE CONSTRAINT "workspaces_archived_by_fkey";

-- 1d. The SET NULL scans need an index on the column (lane_prefs, digests and boards.invite_link_by already lead with it).
-- Small tables (one row per template / rule / flow / workspace): a plain index in the transaction.
CREATE INDEX IF NOT EXISTS "card_templates_created_by_idx" ON "card_templates"("created_by");
CREATE INDEX IF NOT EXISTS "card_recurrences_created_by_idx" ON "card_recurrences"("created_by");
CREATE INDEX IF NOT EXISTS "flows_created_by_idx" ON "flows"("created_by");
CREATE INDEX IF NOT EXISTS "workspaces_archived_by_idx" ON "workspaces"("archived_by");

-- 2. The guard and the cleanup. BEFORE DELETE runs before the foreign keys act, in the same transaction as the
-- platform's DELETE FROM users: an exception rolls the whole deletion back.
CREATE OR REPLACE FUNCTION lanefold_before_user_delete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  solo integer[];
  blocked integer;
  paid integer;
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
