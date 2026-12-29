-- Card links and mirror cards (docs/product/features/card-links.md, roadmap item 9). Expand only: safe for the previous
-- version of the code, which never reads or writes card_links and does not know card_mirrors.
--   card_links      reused (ROADMAP D10): kinds `relates` and `duplicates` only (the route never writes `blocks`); it had
--                   no foreign keys, so a deleted card's links now go with it (cascade), added NOT VALID here and
--                   validated in 20261229170300. Rows that already point at a missing card, and rows of any other
--                   kind, are removed first.
--   card_mirrors    new: a card shown on another board of the same workspace, in that board's list, at its own position.
-- The pair key (one link per pair of cards) and the linked_card_id index are built CONCURRENTLY in their own files.
BEGIN;

DELETE FROM "card_links" l
 WHERE NOT EXISTS (SELECT 1 FROM "cards" c WHERE c.id = l.card_id)
    OR NOT EXISTS (SELECT 1 FROM "cards" c WHERE c.id = l.linked_card_id);
-- Only `relates` and `duplicates` stay: legacy `blocks` rows (blocking dependencies were removed, ROADMAP D1) go first,
-- so a pair linked as `blocks` and `relates` keeps its `relates` row, never the older `blocks` one.
DELETE FROM "card_links" WHERE "kind" NOT IN ('relates', 'duplicates');
-- The pair key (20261229170100) allows one link per pair: keep the oldest of any pair linked twice.
DELETE FROM "card_links" a USING "card_links" b
 WHERE LEAST(a.card_id, a.linked_card_id) = LEAST(b.card_id, b.linked_card_id)
   AND GREATEST(a.card_id, a.linked_card_id) = GREATEST(b.card_id, b.linked_card_id)
   AND a.id > b.id;

ALTER TABLE "card_links" ADD CONSTRAINT "card_links_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "cards"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "card_links" ADD CONSTRAINT "card_links_linked_card_id_fkey" FOREIGN KEY ("linked_card_id") REFERENCES "cards"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
-- A card is never linked to itself.
ALTER TABLE "card_links" ADD CONSTRAINT "card_links_not_self_check" CHECK ("card_id" <> "linked_card_id") NOT VALID;

CREATE TABLE "card_mirrors" (
    "id" SERIAL NOT NULL,
    "workspace_id" INTEGER NOT NULL,
    "card_id" INTEGER NOT NULL,
    "board_id" INTEGER NOT NULL,
    "lane_id" INTEGER NOT NULL,
    "position" VARCHAR(64) COLLATE "C" NOT NULL,
    "created_by" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "card_mirrors_pkey" PRIMARY KEY ("id")
);

-- One mirror of a card per board; it leads with card_id (the cards foreign key, the "Mirrored on" list of a card).
CREATE UNIQUE INDEX "card_mirrors_card_id_board_id_key" ON "card_mirrors"("card_id", "board_id");
-- The board read (a board's mirrors by list and position) and the boards foreign key.
CREATE INDEX "card_mirrors_board_id_lane_id_position_id_idx" ON "card_mirrors"("board_id", "lane_id", "position", "id");
CREATE INDEX "card_mirrors_lane_id_idx" ON "card_mirrors"("lane_id");
CREATE INDEX "card_mirrors_created_by_idx" ON "card_mirrors"("created_by");

ALTER TABLE "card_mirrors" ADD CONSTRAINT "card_mirrors_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "cards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "card_mirrors" ADD CONSTRAINT "card_mirrors_board_id_fkey" FOREIGN KEY ("board_id") REFERENCES "boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "card_mirrors" ADD CONSTRAINT "card_mirrors_lane_id_fkey" FOREIGN KEY ("lane_id") REFERENCES "lanes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "card_mirrors" ADD CONSTRAINT "card_mirrors_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
