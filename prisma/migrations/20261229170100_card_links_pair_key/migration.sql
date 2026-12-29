-- One link per pair of cards, whatever the kind or the direction (docs/product/features/card-links.md). An expression
-- index, so it lives in SQL only (schema.prisma's CardLink says so). CONCURRENTLY, alone in its migration
-- (docs/agent/database.md › Indexes).
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "card_links_pair_key" ON "card_links"(LEAST("card_id", "linked_card_id"), GREATEST("card_id", "linked_card_id"));
