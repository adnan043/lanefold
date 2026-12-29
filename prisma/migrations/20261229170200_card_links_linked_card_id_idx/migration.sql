-- card_links(linked_card_id): the new cards foreign key's cascade and a card's incoming links
-- (docs/product/features/card-links.md). CONCURRENTLY, alone in its migration (docs/agent/database.md › Indexes).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "card_links_linked_card_id_idx" ON "card_links"("linked_card_id");
