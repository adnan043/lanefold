-- Workspace export (roadmap item 18, docs/product/features/import-export.md). Expand only: one new, empty table and its
-- trigger; nothing existing changes meaning, safe for the previous version of the code. The table is new, so its
-- indexes are built here, in the same transaction (no CONCURRENTLY needed on an empty table).
BEGIN;

CREATE TABLE "workspace_exports" (
    "id" SERIAL NOT NULL,
    "workspace_id" INTEGER NOT NULL,
    "requested_by" INTEGER,
    "status" VARCHAR(10) NOT NULL DEFAULT 'queued',
    "file_id" VARCHAR(32),
    "size_bytes" INTEGER NOT NULL DEFAULT 0,
    "boards" INTEGER NOT NULL DEFAULT 0,
    "cards" INTEGER NOT NULL DEFAULT 0,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "error" VARCHAR(32),
    "email_problem" VARCHAR(32),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),

    CONSTRAINT "workspace_exports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "workspace_exports_status_check" CHECK ("status" IN ('queued', 'running', 'ready', 'failed'))
);

CREATE INDEX "workspace_exports_workspace_id_created_at_idx" ON "workspace_exports"("workspace_id", "created_at");
CREATE INDEX "workspace_exports_requested_by_idx" ON "workspace_exports"("requested_by");
CREATE INDEX "workspace_exports_expires_at_idx" ON "workspace_exports"("expires_at");
-- One export at a time per workspace: a second start while one waits or runs is refused by the database.
CREATE UNIQUE INDEX "workspace_exports_one_active_idx" ON "workspace_exports"("workspace_id") WHERE "status" IN ('queued', 'running');

ALTER TABLE "workspace_exports" ADD CONSTRAINT "workspace_exports_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workspace_exports" ADD CONSTRAINT "workspace_exports_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A deleted export (expired, or its workspace gone) hands its stored file to the `file-cleanup` job.
CREATE TRIGGER lanefold_workspace_export_file AFTER DELETE ON "workspace_exports"
  FOR EACH ROW WHEN (OLD."file_id" IS NOT NULL) EXECUTE FUNCTION lanefold_enqueue_file('file_id');

COMMIT;
