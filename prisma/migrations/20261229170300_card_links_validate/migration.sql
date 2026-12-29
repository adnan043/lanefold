-- Validate what 20261229170000_card_links added NOT VALID (docs/product/features/card-links.md). VALIDATE CONSTRAINT
-- takes a SHARE UPDATE EXCLUSIVE lock: reads and writes of the table go on while it checks the existing rows (rows
-- pointing at a missing card were deleted there; a self link was never written by any route).
BEGIN;

DELETE FROM "card_links" WHERE "card_id" = "linked_card_id";
ALTER TABLE "card_links" VALIDATE CONSTRAINT "card_links_card_id_fkey";
ALTER TABLE "card_links" VALIDATE CONSTRAINT "card_links_linked_card_id_fkey";
ALTER TABLE "card_links" VALIDATE CONSTRAINT "card_links_not_self_check";

COMMIT;
