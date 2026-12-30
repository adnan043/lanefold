-- Sub-cards (docs/product/features/sub-cards.md, roadmap item 10). Expand only: safe for the previous version of the
-- code, which never reads or writes the new column. A nullable column with no default is a catalog change (instant).
-- The order matters: the partial index on parent_card_id comes next (20261230120100, CONCURRENTLY), and only then the
-- foreign key (20261230120200): its ON DELETE SET NULL fires even NOT VALID, and without the index every card deleted
-- (a board or workspace delete) would scan `cards` for sub-cards. Validated in 20261230120300.
ALTER TABLE "cards" ADD COLUMN "parent_card_id" INTEGER;
