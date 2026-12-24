-- Trello-like board UI (docs/product/features/trello-board-ui.md): card numbers (#n) are hidden on card faces unless a
-- board admin turns them on. Expand only: a new column with a default, nothing existing changes meaning.
--   boards.card_numbers  show each card's number on its face, for everyone on the board (default off)
BEGIN;

ALTER TABLE "boards" ADD COLUMN "card_numbers" BOOLEAN NOT NULL DEFAULT false;

COMMIT;
