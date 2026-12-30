-- `updated_at` on workspace_exports (docs/agent/database.md: on every table). Expand only: a column with a constant-time
-- default on a new, small table; the previous version of the code never names it.
BEGIN;
ALTER TABLE "workspace_exports" ADD COLUMN "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
COMMIT;
