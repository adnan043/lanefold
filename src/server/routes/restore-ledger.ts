import {Hono} from 'hono';
import {validator} from 'hono/validator';

import type {PrismaClient} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import {requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {Viewer} from '../../platform/types';
import {PERMISSIONS} from '../permissions';
import {LEDGER_FORMAT, LEDGER_VERSION, ledgerKeyCheck, ledgerPage, type LedgerEntry, readEntry, REPLAY_MAX, replayLedger} from '../restore-ledger';
import {invalid, objectOf} from '../validation';

/**
 * DATA-7, `site:restore:manage` (owners; /dashboard Users, "After a restore"). src/server/restore-ledger.ts says why.
 *
 *   GET  /site-api/restore-ledger?after=<n>   one page of the ledger (1,000 entries, oldest first) + `next`; the browser
 *                                             joins the pages into the file the owner keeps. No name, no address.
 *   POST /site-api/restore-ledger/replay      {format, version, keyCheck, entries: [≤ 100]} re-applies them in order;
 *                                             answers what it did (and which deletions the database refuses now).
 * Audited: the first page of each download, and every replay (counts only).
 */
type Env = {Variables: {db: PrismaClient; viewer: Viewer}};

const AFTER_RE = /^\d{1,19}$/;

const pageQuery = validator('query', (value, c) => {
  const raw = typeof value.after === 'string' ? value.after : '';
  if (raw !== '' && !AFTER_RE.test(raw)) return invalid(c, {after: {code: 'invalid', message: 'Not a ledger position.'}});
  const after = raw === '' ? 0n : BigInt(raw);
  if (after > 9_223_372_036_854_775_807n) return invalid(c, {after: {code: 'invalid', message: 'Not a ledger position.'}});
  return {after};
});

const replayBody = validator('json', (value, c) => {
  const body = objectOf(value);
  const bad = (message: string) => invalid(c, {file: {code: 'invalid', message}});
  if (!body || body.format !== LEDGER_FORMAT || body.version !== LEDGER_VERSION) return bad('This is not a Lanefold restore ledger file.');
  if (typeof body.keyCheck !== 'string' || !/^[0-9a-f]{0,16}$/.test(body.keyCheck)) return bad('This is not a Lanefold restore ledger file.');
  if (!Array.isArray(body.entries) || body.entries.length === 0 || body.entries.length > REPLAY_MAX) {
    return bad(`Send 1 to ${REPLAY_MAX} entries at a time.`);
  }
  const entries: LedgerEntry[] = [];
  for (const raw of body.entries) {
    const entry = readEntry(raw);
    if (!entry) return bad('The file is damaged: an entry could not be read. Download it again from the site it came from.');
    entries.push(entry);
  }
  return {keyCheck: body.keyCheck, entries};
});

export const restoreLedgerRoutes = new Hono<Env>()
  .get('/restore-ledger', pageQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.RESTORE_MANAGE), withDb, async c => {
    const {after} = c.req.valid('query');
    const db = c.var.db;
    const [page, keyCheck] = await Promise.all([ledgerPage(db, after), ledgerKeyCheck()]);
    if (after === 0n) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'restore.ledger_downloaded', target: ['restore_ledger', 0], meta: {}});
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json({format: LEDGER_FORMAT, version: LEDGER_VERSION, keyCheck, entries: page.entries, next: page.next});
  })

  .post('/restore-ledger/replay', replayBody, withViewer, requireAuth, requirePermission(PERMISSIONS.RESTORE_MANAGE), withDb, async c => {
    const {keyCheck, entries} = c.req.valid('json');
    const db = c.var.db;
    // No key yet ('' : only without a Site Database, which withDb already refused) never matches a file.
    const current = await ledgerKeyCheck();
    const result = await replayLedger(db, entries, current !== '' && keyCheck === current);
    await audit(db, {
      actorUserId: c.var.viewer.id,
      action: 'restore.ledger_replayed',
      target: ['restore_ledger', 0],
      meta: {
        entries: entries.length,
        erased: result.erased,
        alreadyGone: result.alreadyGone,
        blocked: result.blocked.length,
        suppressed: result.suppressed,
        unsuppressed: result.unsuppressed,
        keyMismatch: result.keyMismatch,
      },
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json(result);
  });
