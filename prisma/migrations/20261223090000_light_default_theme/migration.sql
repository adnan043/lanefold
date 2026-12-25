-- Trello-like board UI (docs/product/features/trello-board-ui.md): light is the default theme for everyone, dark an option.
--   user_profiles.theme_mode  default 'system' -> 'light'; every saved 'system' becomes 'light' (the CEO's decision,
--                             2026-12-23). 'dark', 'contrast' and 'light' stay as people chose them; 'system' stays a choice.
BEGIN;

ALTER TABLE "user_profiles" ALTER COLUMN "theme_mode" SET DEFAULT 'light';
UPDATE "user_profiles" SET "theme_mode" = 'light' WHERE "theme_mode" = 'system';

COMMIT;
