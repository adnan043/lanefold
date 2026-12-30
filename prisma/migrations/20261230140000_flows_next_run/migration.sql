-- Schedules (docs/product/features/flows-expansion.md): the UTC moment of a schedule flow's next slot, so the hourly
-- job reads only the schedules that are due (`next_run_at <= now`), page by page, however many there are. Null on every
-- other trigger; a schedule saved before this column gets it on the next hourly run.
BEGIN;
ALTER TABLE "flows" ADD COLUMN "next_run_at" TIMESTAMPTZ(3);
COMMIT;
