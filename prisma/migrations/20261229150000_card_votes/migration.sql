-- Voting on cards (docs/product/features/card-voting.md). Expand only: one new table and two columns with defaults,
-- nothing existing changes meaning, safe for the previous version of the code.
--   card_votes         one vote per person per card (the key makes a vote idempotent)
--   cards.vote_count   the card's votes, kept in step with card_votes in the same transaction
--   boards.voting      the board setting "Voting" (default off)
BEGIN;

CREATE TABLE "card_votes" (
    "card_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "workspace_id" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "card_votes_pkey" PRIMARY KEY ("card_id","user_id")
);

-- The cleanup when someone leaves a workspace or loses a board (user_id, workspace_id), and the user_id foreign key's index.
CREATE INDEX "card_votes_user_id_workspace_id_idx" ON "card_votes"("user_id", "workspace_id");

ALTER TABLE "card_votes" ADD CONSTRAINT "card_votes_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "cards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "card_votes" ADD CONSTRAINT "card_votes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "cards" ADD COLUMN "vote_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "boards" ADD COLUMN "voting" BOOLEAN NOT NULL DEFAULT false;

-- A deleted account's votes go with it (the cascade above); this keeps the counts of the cards it voted on right. A
-- BEFORE trigger, so the rows are still there to count; it runs after lanefold_before_user_delete (name order), whose
-- workspace deletions already took their own cards and votes away.
CREATE OR REPLACE FUNCTION lanefold_card_votes_user_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "cards" c SET "vote_count" = GREATEST(c."vote_count" - 1, 0)
    FROM "card_votes" v WHERE v.user_id = OLD.id AND v.card_id = c.id;
  RETURN OLD;
END $$;

CREATE TRIGGER lanefold_card_votes_user_delete BEFORE DELETE ON "users"
  FOR EACH ROW EXECUTE FUNCTION lanefold_card_votes_user_delete();

COMMIT;
