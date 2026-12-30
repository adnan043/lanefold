-- Sub-cards (docs/product/features/sub-cards.md): the foreign key (a deleted card's sub-cards lose their parent) and the
-- not-self CHECK, both NOT VALID, so the big `cards` table is not scanned under this lock; validated in
-- 20261230120300. After the partial index (20261230120100), which the foreign key's ON DELETE SET NULL uses.
BEGIN;

ALTER TABLE "cards" ADD CONSTRAINT "cards_parent_card_id_fkey" FOREIGN KEY ("parent_card_id") REFERENCES "cards"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
-- A card is never its own parent.
ALTER TABLE "cards" ADD CONSTRAINT "cards_parent_not_self_check" CHECK ("parent_card_id" <> "id") NOT VALID;

COMMIT;
