-- Colour covers and card aging (docs/product/features/card-covers-aging.md). Expand only: new columns with defaults or
-- nullable, nothing existing changes meaning, safe for the previous version of the code.
--   cards.cover_color   a colour cover, one of the ten names in src/lib/card-cover.ts (null = none)
--   cards.cover_full    the colour fills the whole card instead of a band across the top
--   boards.card_aging   cards that sit in one list fade on the board (default off)
BEGIN;

ALTER TABLE "cards" ADD COLUMN "cover_color" VARCHAR(8);
ALTER TABLE "cards" ADD COLUMN "cover_full" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "cards" ADD CONSTRAINT "cards_cover_color_check"
  CHECK ("cover_color" IS NULL OR "cover_color" IN ('green', 'yellow', 'orange', 'red', 'purple', 'blue', 'sky', 'lime', 'pink', 'grey'));
ALTER TABLE "boards" ADD COLUMN "card_aging" BOOLEAN NOT NULL DEFAULT false;

COMMIT;
