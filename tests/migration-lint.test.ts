import {describe, expect, it} from 'vitest';

import {CHECKSUMS_PATH, checksum, HISTORIC, lintChecksums, lintMigrations, lintSql, MIGRATIONS_DIR, readMigrations, statements, TEMPLATE} from '../scripts/migration-lint.ts';

const rules = (sql: string, name = '20990101000000_x') => lintSql(name, sql, {}).map(p => p.rule);

describe('migration lint (DATA-8)', () => {
  it('passes every migration in prisma/migrations', () => {
    expect(lintMigrations(MIGRATIONS_DIR, CHECKSUMS_PATH)).toEqual([]);
  });

  it('allowlists only migrations that exist and still need it', () => {
    const files = readMigrations(MIGRATIONS_DIR);
    for (const name of Object.keys(HISTORIC)) {
      expect(files.has(name), name).toBe(true);
      expect(lintSql(name, files.get(name)!, {}).length, `${name} no longer needs its HISTORIC entry`).toBeGreaterThan(0);
    }
  });

  it('exempts only the named template migrations, and still catches an edit to one once it is recorded', () => {
    const files = readMigrations(MIGRATIONS_DIR);
    for (const name of Object.keys(TEMPLATE)) expect(files.has(name), name).toBe(true);
    const sql = 'CREATE INDEX "t_x_idx" ON "t"("x");';
    const late = {'20260103000000_c': checksum('SELECT 3;')};
    const both = new Map([['20260102000000_b', sql], ['20260103000000_c', 'SELECT 3;']]);
    expect(lintSql('20260102000000_b', sql, {}, {'20260102000000_b': 'why'})).toEqual([]);
    expect(lintChecksums(both, late, {'20260102000000_b': 'why'})).toEqual([]);
    expect(lintSql('20260102000000_b', sql, {}, {}).map(p => p.rule)).toEqual(['index-not-concurrent']);
    expect(lintChecksums(both, late, {}).map(p => p.migration)).toEqual(['20260102000000_b']);
    expect(lintChecksums(both, {...late, '20260102000000_b': checksum('SELECT 2;')}, {'20260102000000_b': 'why'}).map(p => p.migration)).toEqual(['20260102000000_b']);
  });

  it('refuses a plain index on an existing table', () => {
    expect(rules('BEGIN;\nCREATE INDEX "cards_x_idx" ON "cards"("x");\nCOMMIT;')).toEqual(['index-not-concurrent']);
    expect(rules('CREATE UNIQUE INDEX IF NOT EXISTS "c_key" ON public."comments" ("card_id", "client_id");')).toEqual(['index-not-concurrent']);
  });

  it('allows a plain index on a table the same file creates, or one marked small', () => {
    expect(rules('BEGIN;\nCREATE TABLE "things" ("id" SERIAL);\nCREATE INDEX "things_id_idx" ON "things"("id");\nCOMMIT;')).toEqual([]);
    expect(rules('BEGIN;\n-- migration-lint: small-table at most 20 rows per workspace\nCREATE INDEX "plans_x_idx" ON "plans"("x");\nCOMMIT;')).toEqual([]);
  });

  it('wants CONCURRENTLY alone, with no transaction', () => {
    expect(rules('-- why\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "cards_x_idx" ON "cards" ("x");\n')).toEqual([]);
    expect(rules('BEGIN;\nCREATE INDEX CONCURRENTLY "cards_x_idx" ON "cards"("x");\nCOMMIT;')).toEqual(['concurrently-alone']);
    expect(rules('CREATE INDEX CONCURRENTLY "a_idx" ON "cards"("a");\nCREATE INDEX CONCURRENTLY "b_idx" ON "cards"("b");')).toEqual(['concurrently-alone']);
    expect(rules('DROP INDEX CONCURRENTLY "a_idx";\nALTER TABLE "cards" ADD COLUMN "y" INT;')).toEqual(['concurrently-alone']);
  });

  it('does not split inside strings, quoted names or function bodies', () => {
    const sql = `BEGIN;
CREATE FUNCTION f() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'a;b'; RETURN NEW; END; $$ LANGUAGE plpgsql;
COMMENT ON TABLE "x" IS 'it''s; fine';
/* CREATE INDEX "z" ON "y"("z"); */
COMMIT;`;
    expect(statements(sql).map(s => s.sql.split(' ')[0])).toEqual(['BEGIN', 'CREATE', 'COMMENT', 'COMMIT']);
    expect(rules(sql)).toEqual([]);
  });

  it('catches an edited, deleted or out-of-order applied migration', () => {
    const files = new Map([
      ['20260101000000_a', 'SELECT 1;'],
      ['20260102000000_b', 'SELECT 2;'],
      ['20260103000000_c', 'SELECT 3;'],
    ]);
    const recorded = {'20260101000000_a': checksum('SELECT 1;'), '20260103000000_c': checksum('SELECT 3;')};
    expect(lintChecksums(files, recorded).map(p => p.migration)).toEqual(['20260102000000_b']);
    files.set('20260103000000_c', 'SELECT 33;');
    files.delete('20260102000000_b');
    files.delete('20260101000000_a');
    expect(lintChecksums(files, recorded).map(p => p.migration).sort()).toEqual(['20260101000000_a', '20260103000000_c']);
    files.set('20260104000000_d', 'SELECT 4;');
    expect(lintChecksums(new Map([...files, ['20260101000000_a', 'SELECT 1;'], ['20260103000000_c', 'SELECT 3;']]), recorded)).toEqual([]);
  });
});
