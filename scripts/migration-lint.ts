/**
 * Migration lint (audit DATA-8): the rules of docs/agent/database.md that a later migration on a LIVE database must keep.
 *
 *   index-not-concurrent  `CREATE [UNIQUE] INDEX` without CONCURRENTLY on a table this file did not create: it blocks
 *                         every write to that table for the whole build. Build it `CONCURRENTLY`, alone in its own
 *                         migration; a table known to stay small may opt out with a comment line right above the
 *                         statement: `-- migration-lint: small-table <why>`.
 *   concurrently-alone    a `CONCURRENTLY` statement must be the ONLY statement of its file, with no BEGIN: Postgres
 *                         refuses it inside a transaction block, and a failed run leaves the rest half done.
 *   applied-edited        a migration listed in prisma/migration-checksums.json (already applied somewhere) was edited,
 *                         or a new one was inserted BEFORE the newest listed one (it would run out of order).
 *
 * A migration that arrives with a template upgrade is the template's file, never edited or renamed here: see TEMPLATE.
 *
 * Pure functions (tests/migration-lint.test.ts) plus a CLI:
 *   node scripts/migration-lint.ts            lint prisma/migrations, exit 1 on a problem
 *   node scripts/migration-lint.ts --record   then add the checksums of the migrations not listed yet (after a publish)
 * `npm test` runs it over the real folder (the unit test), so `npm run check` fails on a problem.
 */
import {createHash} from 'node:crypto';
import {existsSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

export type Problem = {migration: string; rule: 'index-not-concurrent' | 'concurrently-alone' | 'applied-edited'; message: string};
export type Statement = {sql: string; comments: string};

/**
 * Migrations written before this lint existed that build a plain index on an existing table. Each ran on an empty or
 * pre-launch database (no live data yet), and editing a migration in git is never allowed, so they stay as they are.
 */
const PRE_LAUNCH = 'written before this lint, applied before launch on databases with no live data (audit DATA-8)';
export const HISTORIC: Record<string, string> = {
  '20261102090000_owner_from_platform': PRE_LAUNCH,
  '20261102124901_cards_board_open_idx': PRE_LAUNCH,
  '20261103051050_memberships_workspace_last_event': PRE_LAUNCH,
  '20261103053243_query_plan_indexes': PRE_LAUNCH,
  '20261103100100_workspace_archive': PRE_LAUNCH,
  '20261103110000_sign_up_by_address': PRE_LAUNCH,
  '20261103130000_account_deletion_cleanup': PRE_LAUNCH,
  '20261103140000_chat_thread_index': PRE_LAUNCH,
  '20261103160000_invite_email_status': PRE_LAUNCH,
  '20261103170000_audit_actor_action_idx': PRE_LAUNCH,
  '20261104090000_notification_emails': PRE_LAUNCH,
  '20261104180000_due_reminders': PRE_LAUNCH,
  '20261104190000_notifications_card_idx': PRE_LAUNCH,
  '20261104200000_checklist_item_meta': PRE_LAUNCH,
  '20261104210000_card_number': PRE_LAUNCH,
  '20261104220000_morning_digest': PRE_LAUNCH,
  '20261104230000_stale_cards': PRE_LAUNCH,
  '20261104235000_saved_filter_scope': PRE_LAUNCH,
  '20261105150000_checklist_item_due_time': PRE_LAUNCH,
  '20261109120000_board_sharing': PRE_LAUNCH,
  '20261118130000_message_reactions_one_per_user': PRE_LAUNCH,
  '20261118150000_chat_attachments': PRE_LAUNCH,
  '20261120090000_inbox_per_workspace': PRE_LAUNCH,
  '20261130100000_account_deletion_solo_workspaces': PRE_LAUNCH,
  '20261201100000_server_wave2': PRE_LAUNCH,
};

/**
 * Migrations the TEMPLATE ships (docs/agent/upgrade.md: "The new migration folders arrive with the upgrade. Never edit
 * them"; tests/upgrade.test.ts pins their paths). Their date is the template release's, so one can sort before this
 * app's newest applied migration, and their SQL is not ours to change. List one here only after checking that no later
 * migration of this app depends on the order, and say why its locks are acceptable. Once applied, its checksum is
 * recorded like any other.
 */
export const TEMPLATE: Record<string, string> = {
  '20261130120000_app_device_tokens':
    'template 0.10.34: one nullable column (no rewrite) and one index on refresh_tokens, which the session sweep keeps small; no later migration touches that table',
};

const ALLOW_SMALL = /--\s*migration-lint:\s*small-table\b/i;

/**
 * The statements of a SQL file, split on `;` outside quotes, comments and dollar-quoted bodies (functions, DO blocks).
 * `sql` has comments removed and whitespace collapsed; `comments` are the comment lines written before it.
 */
export function statements(text: string): Statement[] {
  const out: Statement[] = [];
  let sql = '';
  let comments = '';
  let i = 0;
  const push = () => {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s) out.push({sql: s, comments});
    sql = '';
    comments = '';
  };
  while (i < text.length) {
    const ch = text[i]!;
    const two = text.slice(i, i + 2);
    if (two === '--') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      comments += text.slice(i, stop) + '\n';
      i = stop;
    } else if (two === '/*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      comments += text.slice(i, stop) + '\n';
      i = stop;
    } else if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === ch && text[j + 1] === ch) j += 2;
        else if (text[j] === ch) break;
        else j++;
      }
      sql += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(text.slice(i))?.[0];
      if (tag) {
        const end = text.indexOf(tag, i + tag.length);
        const stop = end === -1 ? text.length : end + tag.length;
        sql += text.slice(i, stop);
        i = stop;
      } else {
        sql += ch;
        i++;
      }
    } else if (ch === ';') {
      push();
      i++;
    } else {
      sql += ch;
      i++;
    }
  }
  push();
  return out;
}

const unquote = (name: string) => name.replace(/"/g, '').replace(/^public\./i, '').toLowerCase();
/** A table name: `cards`, `"cards"`, `public."cards"`. */
const NAME = String.raw`((?:"[^"]+"|\w+)(?:\.(?:"[^"]+"|\w+))?)`;
const CREATE_TABLE = new RegExp(String.raw`^CREATE (?:UNLOGGED )?TABLE (?:IF NOT EXISTS )?${NAME}`, 'i');
const CREATE_INDEX = new RegExp(String.raw`^CREATE (?:UNIQUE )?INDEX (CONCURRENTLY )?(?:IF NOT EXISTS )?(?:(?:"[^"]+"|\w+) )?ON (?:ONLY )?${NAME}`, 'i');
const CONCURRENT = /^(?:CREATE (?:UNIQUE )?INDEX|DROP INDEX|REINDEX(?: \w+)?) CONCURRENTLY\b/i;
const TRANSACTION = /^(?:BEGIN|START TRANSACTION|COMMIT|END|ROLLBACK)\b/i;

/** The index and transaction rules for one migration file. */
export function lintSql(
  migration: string,
  text: string,
  historic: Record<string, string> = HISTORIC,
  template: Record<string, string> = TEMPLATE
): Problem[] {
  const problems: Problem[] = [];
  const list = statements(text);
  const created = new Set<string>();
  const concurrent = list.filter(s => CONCURRENT.test(s.sql));
  if (concurrent.length && (list.length > 1 || list.some(s => TRANSACTION.test(s.sql)))) {
    problems.push({
      migration,
      rule: 'concurrently-alone',
      message: `A CONCURRENTLY statement must be alone in its migration, with no BEGIN/COMMIT (this file has ${list.length} statements).`,
    });
  }
  for (const s of list) {
    const table = CREATE_TABLE.exec(s.sql)?.[1];
    if (table) created.add(unquote(table));
    const index = CREATE_INDEX.exec(s.sql);
    if (!index || index[1]) continue;
    const on = unquote(index[2]!);
    if (created.has(on) || ALLOW_SMALL.test(s.comments) || migration in historic || migration in template) continue;
    problems.push({
      migration,
      rule: 'index-not-concurrent',
      message: `"${on}" already exists: build this index with CREATE INDEX CONCURRENTLY IF NOT EXISTS, alone in its own migration (docs/agent/database.md), or mark a table that stays small with "-- migration-lint: small-table <why>" above it.`,
    });
  }
  return problems;
}

export const checksum = (text: string) => createHash('sha256').update(text).digest('hex');

/** Edited applied migrations, and new ones placed before the newest applied one. `files`: name → SQL, in name order. */
export function lintChecksums(files: Map<string, string>, recorded: Record<string, string>, template: Record<string, string> = TEMPLATE): Problem[] {
  const problems: Problem[] = [];
  const names = [...files.keys()].sort();
  const newest = Object.keys(recorded).sort().at(-1) ?? '';
  for (const [name, sum] of Object.entries(recorded)) {
    const text = files.get(name);
    if (text === undefined) problems.push({migration: name, rule: 'applied-edited', message: 'This applied migration was deleted or renamed: put it back.'});
    else if (checksum(text) !== sum) problems.push({migration: name, rule: 'applied-edited', message: 'This applied migration was edited: put it back (`git checkout`) and write a NEW migration for the change.'});
  }
  for (const name of names) {
    if (!(name in recorded) && !(name in template) && name < newest) {
      problems.push({migration: name, rule: 'applied-edited', message: `This new migration sorts before the applied ${newest}: give it a later timestamp.`});
    }
  }
  return problems;
}

/** Every migration folder's SQL, in name order. */
export function readMigrations(dir: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name, 'migration.sql');
    if (existsSync(path)) files.set(name, readFileSync(path, 'utf8'));
  }
  return files;
}

/** The whole lint over a migrations folder and its checksum list. */
export function lintMigrations(dir: string, checksumsPath: string): Problem[] {
  const files = readMigrations(dir);
  const recorded = existsSync(checksumsPath) ? (JSON.parse(readFileSync(checksumsPath, 'utf8')) as Record<string, string>) : {};
  return [...lintChecksums(files, recorded), ...[...files].flatMap(([name, text]) => lintSql(name, text))];
}

const root = fileURLToPath(new URL('..', import.meta.url));
export const MIGRATIONS_DIR = join(root, 'prisma', 'migrations');
export const CHECKSUMS_PATH = join(root, 'prisma', 'migration-checksums.json');

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const problems = lintMigrations(MIGRATIONS_DIR, CHECKSUMS_PATH);
  for (const p of problems) console.error(`${p.migration}: [${p.rule}] ${p.message}`);
  if (problems.length) process.exit(1);
  if (process.argv.includes('--record')) {
    const recorded = existsSync(CHECKSUMS_PATH) ? (JSON.parse(readFileSync(CHECKSUMS_PATH, 'utf8')) as Record<string, string>) : {};
    for (const [name, text] of readMigrations(MIGRATIONS_DIR)) recorded[name] ??= checksum(text);
    writeFileSync(CHECKSUMS_PATH, JSON.stringify(recorded, null, 2) + '\n');
  }
  console.log('Migrations: no problems found.');
}
