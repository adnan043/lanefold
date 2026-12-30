-- Validate what 20261230120200_sub_cards_constraints added NOT VALID (docs/product/features/sub-cards.md). VALIDATE CONSTRAINT takes
-- a SHARE UPDATE EXCLUSIVE lock: reads and writes of `cards` go on while it checks the existing rows (the column is new,
-- so every row written before it is NULL; the routes never write a missing or self parent).
BEGIN;

ALTER TABLE "cards" VALIDATE CONSTRAINT "cards_parent_card_id_fkey";
ALTER TABLE "cards" VALIDATE CONSTRAINT "cards_parent_not_self_check";

COMMIT;
