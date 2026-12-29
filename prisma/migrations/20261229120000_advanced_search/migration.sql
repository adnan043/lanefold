BEGIN;

-- Advanced search (docs/product/features/advanced-search.md) also finds comment text, checklist item text and
-- attachment names with ILIKE '%word%'. Trigram indexes for them, the same optional speed-up as search_trigram: the
-- query is identical and correct without them. If the database does not allow pg_trgm, this migration still succeeds
-- (it just creates nothing) and search keeps scanning one workspace's rows; run it again by hand once it is allowed.
DO $$
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_trgm unavailable (%): advanced search stays unindexed', SQLERRM;
  END;

  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE INDEX IF NOT EXISTS "comments_body_md_trgm_idx" ON "comments" USING GIN ("body_md" gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS "checklist_items_text_trgm_idx" ON "checklist_items" USING GIN ("text" gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS "attachments_name_trgm_idx" ON "attachments" USING GIN ("name" gin_trgm_ops);
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'advanced search trigram indexes skipped: %', SQLERRM;
END $$;

COMMIT;
