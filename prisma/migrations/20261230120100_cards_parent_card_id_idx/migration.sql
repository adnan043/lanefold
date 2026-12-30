-- cards(parent_card_id), only the rows that have a parent: a parent's sub-cards (the card panel, the progress on the card
-- face) and the new foreign key's ON DELETE SET NULL (docs/product/features/sub-cards.md). Partial, so the many cards
-- without a parent cost nothing. CONCURRENTLY, alone in its migration (docs/agent/database.md › Indexes).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "cards_parent_card_id_idx" ON "cards"("parent_card_id") WHERE "parent_card_id" IS NOT NULL;
