-- Audit 2026-12-03, fix group 2.6 (DATA-7). Expand only: nothing existing changes meaning.
-- restore_ledger: an append-only list of every account erasure and every change to the email suppression list, so that
-- after the database is restored from a backup the site's owners can put them back (/dashboard Users, "After a
-- restore"; docs/product/RUNBOOK.md §3e). Filled by triggers, so every path is covered (the managed delete-account
-- route, an admin delete, the opt-out page, the Resend webhook, a re-opt-in, a re-key).
--   erased        user_id + user_created_at of a deleted account (the pair, so a replay never deletes a different
--                 person who got the same id after the restore). No name, no address.
--   suppressed    email_hash + reason of a row added to email_suppressions (or its reason changed).
--   unsuppressed  email_hash of a row taken off (a re-opt-in, or a row moved to its re-keyed hash).
-- No foreign key on purpose: the entry must outlive the user row. Kept with the data (the owner downloads a copy
-- before a restore: the platform offers no storage outside the restored database for data; RUNBOOK §3e).
BEGIN;

CREATE TABLE "restore_ledger" (
    "id" BIGSERIAL NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "user_id" INTEGER,
    "user_created_at" TIMESTAMP(3),
    "email_hash" VARCHAR(64),
    "reason" VARCHAR(16),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "restore_ledger_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restore_ledger_kind_check" CHECK (
        ("kind" = 'erased' AND "user_id" IS NOT NULL AND "user_created_at" IS NOT NULL)
        OR ("kind" = 'suppressed' AND "email_hash" IS NOT NULL AND "reason" IS NOT NULL)
        OR ("kind" = 'unsuppressed' AND "email_hash" IS NOT NULL))
);

CREATE OR REPLACE FUNCTION lanefold_ledger_user_erased() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "restore_ledger" ("kind", "user_id", "user_created_at") VALUES ('erased', OLD.id, OLD.created_at);
  RETURN OLD;
END $$;

CREATE OR REPLACE FUNCTION lanefold_ledger_suppression() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO "restore_ledger" ("kind", "email_hash") VALUES ('unsuppressed', OLD.email_hash);
    RETURN OLD;
  END IF;
  -- An UPDATE that changed nothing that matters (the same hash and reason) is not an event.
  IF TG_OP = 'UPDATE' AND NEW.email_hash = OLD.email_hash AND NEW.reason = OLD.reason THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.email_hash <> OLD.email_hash THEN
    INSERT INTO "restore_ledger" ("kind", "email_hash") VALUES ('unsuppressed', OLD.email_hash);
  END IF;
  INSERT INTO "restore_ledger" ("kind", "email_hash", "reason") VALUES ('suppressed', NEW.email_hash, NEW.reason);
  RETURN NEW;
END $$;

-- AFTER: only a deletion that really happened (the BEFORE trigger lanefold_before_user_delete may refuse it) is kept,
-- in the same transaction as the deletion.
CREATE TRIGGER lanefold_ledger_user_erased AFTER DELETE ON "users"
  FOR EACH ROW EXECUTE FUNCTION lanefold_ledger_user_erased();
CREATE TRIGGER lanefold_ledger_suppression AFTER INSERT OR UPDATE OR DELETE ON "email_suppressions"
  FOR EACH ROW EXECUTE FUNCTION lanefold_ledger_suppression();

-- The list as it stands now, so a copy taken from here on is complete for suppressions. (Erasures before this
-- migration left no account row to copy: the site is not live yet.)
INSERT INTO "restore_ledger" ("kind", "email_hash", "reason", "created_at")
SELECT 'suppressed', "email_hash", "reason", "created_at" FROM "email_suppressions" ORDER BY "created_at", "email_hash";

COMMIT;
