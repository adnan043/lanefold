-- Board watch (docs/product/features/board-watch.md). Expand only: one new table, nothing existing changes meaning,
-- safe for the previous version of the code.
--   board_watchers   who watches which board (their own flag); the notification fan-out reads it by board
BEGIN;

CREATE TABLE "board_watchers" (
    "board_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "workspace_id" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_watchers_pkey" PRIMARY KEY ("board_id","user_id")
);

-- The cleanup when someone leaves a workspace (user_id, workspace_id), and the user_id foreign key's index.
CREATE INDEX "board_watchers_user_id_workspace_id_idx" ON "board_watchers"("user_id", "workspace_id");

ALTER TABLE "board_watchers" ADD CONSTRAINT "board_watchers_board_id_fkey" FOREIGN KEY ("board_id") REFERENCES "boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "board_watchers" ADD CONSTRAINT "board_watchers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
