-- Item 20 (docs/product/features/import-export-files.md): a file an import attached is keyed by its import and a
-- per-file key, so a retried import never attaches the same file twice. Expand only: two nullable columns (no rewrite,
-- the previous code never names them). The partial unique index comes next, CONCURRENTLY, in its own migration.
BEGIN;
ALTER TABLE "attachments" ADD COLUMN "import_id" VARCHAR(40);
ALTER TABLE "attachments" ADD COLUMN "import_file" VARCHAR(64);
COMMIT;
