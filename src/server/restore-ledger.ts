import type {PrismaClient} from '../generated/prisma/client';
import {sha256Hex} from '../platform/auth/encoding';
import {cache, userKey} from '../platform/cache';
import {emailKey} from './email-key';

/**
 * DATA-7: account erasures and email suppressions must survive a restore of the database from a backup.
 *
 * Triggers (migration 20261203220000_restore_ledger) append every account deletion (`erased`: user id + created_at)
 * and every change to `email_suppressions` (`suppressed` / `unsuppressed`: the keyed address hash) to `restore_ledger`,
 * in the same transaction as the change. The platform offers no store OUTSIDE the restored database for data (files.md:
 * "Not for: data (use the Site Database)"; AGENTS.md: no KV/R2/D1/bucket), so the ledger lives with the data and the
 * owner keeps the copy that matters:
 *   1. BEFORE a restore: download the ledger from /dashboard Users ("After a restore") on the live site. It holds no
 *      name and no address: user ids with their creation time, and keyed address hashes.
 *   2. AFTER the restore (and the publish that brings this code back): upload that file there. `replayLedger` deletes
 *      the accounts again and re-applies the suppression list, in the order they happened. Repeat-safe.
 * docs/product/RUNBOOK.md §3e is the procedure.
 *
 * An erasure is replayed only when BOTH the id and the creation time match, so an id handed to someone new after the
 * restore is never deleted. A deletion the trigger refuses now (the restored data differs: the person is again the last
 * owner of a shared workspace, say) is reported, not forced: the owner sorts it out and replays again.
 * Suppression hashes are keyed with the site's email key (email-key.ts, kept in the database). `keyCheck` fingerprints
 * that key: a file made under another key is refused for suppressions (its hashes would match nobody).
 */
export const LEDGER_FORMAT = 'lanefold-restore-ledger';
export const LEDGER_VERSION = 1;
/** Entries one GET page answers (about 110 bytes each in JSON). */
export const LEDGER_PAGE = 1000;
/** Entries one replay call takes (the browser sends the file in parts; the Site API body limit is 64 KB). */
export const REPLAY_MAX = 100;

export const SUPPRESSION_REASONS = ['unsubscribed', 'bounced', 'complained'] as const;
export type LedgerEntry =
  | {k: 'erased'; u: number; c: string}
  | {k: 'suppressed'; h: string; r: (typeof SUPPRESSION_REASONS)[number]}
  | {k: 'unsuppressed'; h: string};

const HASH_RE = /^[0-9a-f]{64}$/;
/** `users.created_at` is `timestamp(3)` (no zone): written and read back as this exact text. */
const STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/;
const INT4_MAX = 2_147_483_647;

/** One entry of an uploaded file, or null when it is malformed. Pure. */
export function readEntry(value: unknown): LedgerEntry | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.k === 'erased') {
    const u = v.u;
    const c = v.c;
    if (typeof u !== 'number' || !Number.isSafeInteger(u) || u < 1 || u > INT4_MAX) return null;
    if (typeof c !== 'string' || !STAMP_RE.test(c) || Number.isNaN(Date.parse(`${c}Z`))) return null;
    return {k: 'erased', u, c};
  }
  if (v.k === 'suppressed') {
    if (typeof v.h !== 'string' || !HASH_RE.test(v.h)) return null;
    if (!(SUPPRESSION_REASONS as readonly unknown[]).includes(v.r)) return null;
    return {k: 'suppressed', h: v.h, r: v.r as (typeof SUPPRESSION_REASONS)[number]};
  }
  if (v.k === 'unsuppressed') {
    if (typeof v.h !== 'string' || !HASH_RE.test(v.h)) return null;
    return {k: 'unsuppressed', h: v.h};
  }
  return null;
}

/** A short fingerprint of the email key (never the key): '' when the site has no key yet. */
export async function ledgerKeyCheck(): Promise<string> {
  const key = await emailKey();
  return key ? (await sha256Hex(`lanefold:restore-ledger-key-check:v1:${key}`)).slice(0, 16) : '';
}

type Row = {n: string; k: string; u: number | null; c: string | null; h: string | null; r: string | null};

/** One page of the ledger after entry `after` (keyset on the primary key), oldest first. ONE query. */
export async function ledgerPage(db: Pick<PrismaClient, '$queryRaw'>, after: bigint): Promise<{entries: (LedgerEntry & {n: string})[]; next: string | null}> {
  const rows = await db.$queryRaw<Row[]>`
    SELECT id::text AS n, kind AS k, user_id AS u,
           to_char(user_created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS c, email_hash AS h, reason AS r
    FROM restore_ledger WHERE id > ${after}::bigint ORDER BY id LIMIT ${LEDGER_PAGE + 1}::int`;
  const page = rows.slice(0, LEDGER_PAGE);
  const entries = page.flatMap(row => {
    const entry = readEntry({k: row.k, u: row.u, c: row.c, h: row.h, r: row.r});
    return entry ? [{n: row.n, ...entry}] : [];
  });
  return {entries, next: rows.length > LEDGER_PAGE ? page.at(-1)!.n : null};
}

export type ReplayResult = {
  /** Accounts deleted again. */
  erased: number;
  /** Erasures with nothing to do: no account with that id AND creation time (already gone, or never restored). */
  alreadyGone: number;
  /** Erasures the database refuses now, with the reason code of the deletion trigger. */
  blocked: {u: number; reason: string}[];
  /** Suppression rows added or changed / taken off. */
  suppressed: number;
  unsuppressed: number;
  /** Suppression entries not applied because the file was made under another email key. */
  keyMismatch: number;
};

const BLOCK_REASONS = /\b(last_workspace_owner|workspace_has_guests|paid_workspace|paying_subscription)\b/;

/**
 * Re-applies up to REPLAY_MAX entries, in file order. Repeat-safe: a deleted account is gone, and a suppression that is
 * already there changes nothing (and so adds nothing to the ledger). The ledger triggers record what this changes,
 * so the restored ledger is whole again afterwards.
 */
export async function replayLedger(db: PrismaClient, entries: LedgerEntry[], keyMatches: boolean): Promise<ReplayResult> {
  const result: ReplayResult = {erased: 0, alreadyGone: 0, blocked: [], suppressed: 0, unsuppressed: 0, keyMismatch: 0};
  // Suppressions: the last entry for each hash is where it stands (later entries win), applied in two statements.
  const last = new Map<string, LedgerEntry>();
  for (const entry of entries) {
    if (entry.k === 'erased') continue;
    if (!keyMatches) result.keyMismatch += 1;
    else {
      last.delete(entry.h); // keep insertion order = order of the last change
      last.set(entry.h, entry);
    }
  }
  const add = [...last.values()].filter((e): e is Extract<LedgerEntry, {k: 'suppressed'}> => e.k === 'suppressed');
  const drop = [...last.values()].filter(e => e.k === 'unsuppressed').map(e => (e as {h: string}).h);
  if (add.length) {
    result.suppressed = await db.$executeRaw`
      INSERT INTO email_suppressions (email_hash, reason)
      SELECT h, r FROM unnest(${add.map(e => e.h)}::text[], ${add.map(e => e.r)}::text[]) AS x(h, r)
      ON CONFLICT (email_hash) DO UPDATE SET reason = EXCLUDED.reason WHERE email_suppressions.reason <> EXCLUDED.reason`;
  }
  if (drop.length) {
    result.unsuppressed = await db.$executeRaw`DELETE FROM email_suppressions WHERE email_hash = ANY(${drop}::text[])`;
  }
  const erasures = entries.filter((e): e is Extract<LedgerEntry, {k: 'erased'}> => e.k === 'erased');
  if (erasures.length) {
    // As the managed delete-account route does: an owner seat pointing at one of these accounts (id AND creation time
    // matching) is let go first. ONE statement for all of them.
    await db.$executeRaw`
      UPDATE auth_state SET owner_user_id = NULL
      WHERE id = 1 AND owner_user_id IN (
        SELECT u.id FROM users u
        JOIN unnest(${erasures.map(e => e.u)}::int[], ${erasures.map(e => e.c)}::text[]) AS x(id, c)
          ON u.id = x.id AND u.created_at = x.c::timestamp(3))`;
  }
  // Erasures: one DELETE each (at most REPLAY_MAX per call, deliberately not one statement): the deletion trigger may
  // refuse one, and that must not stop the others.
  for (const entry of erasures) {
    try {
      const gone = await db.$executeRaw`DELETE FROM users WHERE id = ${entry.u}::int AND created_at = ${entry.c}::timestamp(3)`;
      if (gone > 0) {
        result.erased += 1;
        await cache.delPrefix(userKey(entry.u, '')).catch(() => undefined);
      } else result.alreadyGone += 1;
    } catch (error) {
      const reason = BLOCK_REASONS.exec((error as Error).message)?.[1];
      if (!reason) throw error;
      result.blocked.push({u: entry.u, reason});
    }
  }
  return result;
}
