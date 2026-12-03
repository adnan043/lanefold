import {afterAll, beforeAll, describe, expect, it} from 'vitest';

import {configureEnv, DATABASE_URL, db} from './support/harness';

/**
 * Audit DATA-1: a foreign key whose column leads no index makes every delete (or key update) of the parent scan the
 * child table: an account deletion cascading through lanes -> cards -> checklists / attachments took up to a minute.
 * Every foreign key in the schema must have an index whose FIRST column is the key's first column. Checked on the
 * migrated database (the real catalog), so a new table or relation without its index fails here.
 */
/** Foreign keys allowed without a leading index, with the reason. Keep it empty unless a table is tiny and fixed. */
const ALLOWED: string[] = [];

describe.skipIf(!DATABASE_URL)('foreign keys have an index leading with their column (integration, real Postgres)', () => {
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());

  it('every foreign key column leads some index', async () => {
    const missing = await db.$queryRaw<{fk: string}[]>`
      SELECT c.conrelid::regclass::text || '.' || a.attname || ' (' || c.conname || ')' AS fk
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
         AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1] AND i.indisvalid)
       ORDER BY 1`;
    expect(missing.map(r => r.fk).filter(fk => !ALLOWED.includes(fk))).toEqual([]);
  });
});
