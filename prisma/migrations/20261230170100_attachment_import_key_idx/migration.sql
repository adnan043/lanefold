-- Item 20: one row per (import, file key) among the rows an import made; it also serves the per-import totals (count and
-- bytes). Partial and SQL only, like the other partial indexes on attachments (schema.prisma NOTE).
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "attachments_import_file_key" ON "attachments" ("import_id", "import_file") WHERE "import_id" IS NOT NULL;
