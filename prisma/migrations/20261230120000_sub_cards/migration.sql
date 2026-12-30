-- Sub-cards (docs/product/features/sub-cards.md, roadmap item 10). Expand only: safe for the previous version of the
-- code, which never reads or writes the new column. A nullable column with no default is a catalog change (instant);
-- the foreign key (a deleted card's sub-cards lose their parent) and the not-self CHECK are added NOT VALID, so the
-- big `cards` table is not scanned under this lock, and validated in 20261230120200. The partial index on
-- parent_card_id is built CONCURRENTLY in its own file (20261230120100).
BEGIN;

ALTER TABLE "cards" ADD COLUMN "parent_card_id" INTEGER;
ALTER TABLE "cards" ADD CONSTRAINT "cards_parent_card_id_fkey" FOREIGN KEY ("parent_card_id") REFERENCES "cards"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
-- A card is never its own parent.
ALTER TABLE "cards" ADD CONSTRAINT "cards_parent_not_self_check" CHECK ("parent_card_id" <> "id") NOT VALID;

COMMIT;
