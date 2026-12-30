import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {FILE_IMPORT_LIMITS} from '../../lib/import-files';
import {isImportId} from '../../lib/trello-import';
import {config} from '../../platform/config';
import {storageUsage} from '../../platform/files';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {getEntitlements} from '../entitlements';
import {createUpload} from '../files';
import {readMeta, startRecord} from '../import-start';
import {softCheck} from '../soft-limit';
import {idOf, intField, invalid, objectOf, type FieldError} from '../validation';
import {STORAGE_OFF} from '../workspace-export';
import {boardAccess, membership, notFound, rankOf} from '../workspaces';
import {uploadInput} from './card-detail';

/**
 * Attachment files of an import (roadmap item 20, docs/product/features/import-export-files.md). Mounted ONCE at `/` in
 * `app.ts`. The browser unzips (never the server) and sends each file through the NORMAL attachment path:
 *
 *   POST /workspaces/:id/import/files/check   {files, bytes}: will they fit? (the plan's file size, the storage left)
 *   POST /boards/:id/import/files             step 1 for ONE file of an import: the attachment upload's own rules
 *                                             (`uploadInput`), then `createUpload` (private). Idempotent per file key.
 *   then the browser PUTs the bytes straight to storage, and the EXISTING `POST /attachments/:id/complete` confirms
 *   (stored size and type, the plan's file size again, counters, activity, the first image as cover).
 *
 * A file joins a card THIS user's import made on THIS board: the import's start record (`startRecord`, the actor in its
 * where) names the board, and the card is found by `(board_id, import_id, external_id)`. The row keeps `(import_id,
 * import_file)` under a partial unique index, so a retried import never attaches a file twice. Per import: at most 5,000
 * files and 5 GB, counted from those rows. Guards in order: sign-in, board access (none, another workspace: 404; a
 * viewer: 403), the demo admin (403, D11), archived board, read-only workspace, the import, the plan's file size, the
 * hourly budget. Answers carry no file id of storage, no link and no address.
 */

const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const FILES_PER_HOUR = 6000;
const CHECKS_PER_HOUR = 60;
const ATTACHMENTS_PER_CARD = 50;
/** Unfinished uploads of one import within an upload URL's life (15 minutes): the browser runs 3 at a time. */
const UNFINISHED_PER_IMPORT = 12;
const EXT_RE = /^[A-Za-z0-9_-]{1,64}$/;

const forbidden = (c: {json: (b: unknown, s: 403) => Response}) => c.json(problem('forbidden', 'You do not have access to this.'), 403);

const checkBody = validator('json', (value, c) => {
  const v = objectOf(value) ?? {};
  const files = intField(v.files, 1, Number.MAX_SAFE_INTEGER);
  const bytes = intField(v.bytes, 1, Number.MAX_SAFE_INTEGER);
  const errors: Record<string, FieldError> = {};
  if (!files.ok) errors.files = files.error;
  if (!bytes.ok) errors.bytes = bytes.error;
  if (!files.ok || !bytes.ok) return invalid(c, errors);
  return {files: files.value, bytes: bytes.value};
});

type FileBody = {importId: string; ext: string; key: string; name: string; contentType: string; size: number};
const fileBody = validator('json', (value, c) => {
  const v = objectOf(value) ?? {};
  const errors: Record<string, FieldError> = {};
  if (!isImportId(v.importId)) errors.importId = {code: 'invalid', message: 'Start the import again.'};
  if (typeof v.ext !== 'string' || !EXT_RE.test(v.ext)) errors.ext = {code: 'invalid', message: 'Unknown card.'};
  if (typeof v.key !== 'string' || !FILE_IMPORT_LIMITS.keyPattern.test(v.key)) errors.key = {code: 'invalid', message: 'Unknown file.'};
  const file = uploadInput(v);
  if (!file.ok) Object.assign(errors, file.errors);
  if (Object.keys(errors).length || !file.ok) return invalid(c, errors);
  return {importId: v.importId as string, ext: v.ext as string, key: v.key as string, ...file.value} satisfies FileBody;
});

const tooBig = (c: {json: (b: unknown, s: 413) => Response}) =>
  c.json(problem('import_files_too_big', `An import takes at most ${FILE_IMPORT_LIMITS.totalBytes / 1024 ** 3} GB of files.`), 413);
const tooMany = (c: {json: (b: unknown, s: 413) => Response}) =>
  c.json(problem('import_files_too_many', `An import takes at most ${FILE_IMPORT_LIMITS.files.toLocaleString('en')} files.`), 413);

export const importFileRoutes = new Hono()
  .post('/workspaces/:id/import/files/check', checkBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const workspaceId = idOf(c.req.param('id'));
    if (!workspaceId) return notFound(c);
    const member = await membership(db, workspaceId, userId);
    if (!member) return notFound(c);
    if (rankOf(member.role) < 2) return forbidden(c);
    const {files, bytes} = c.req.valid('json');
    if (files > FILE_IMPORT_LIMITS.files) return tooMany(c);
    if (bytes > FILE_IMPORT_LIMITS.totalBytes) return tooBig(c);
    const [limit, ent] = await Promise.all([softCheck(userId, 'import-files-check', CHECKS_PER_HOUR, 3600), getEntitlements(db, workspaceId)]);
    if (!ent) return notFound(c);
    if (limit.limited) return c.json(problem('rate_limited', 'You checked many imports in the last hour. Try again later.'), 429);
    await limit.record();
    let maxFileBytes = ent.limits.maxFileBytes;
    // A dev machine with no Site Key keeps files in memory (src/server/files.ts): nothing to ask.
    if (config.siteKey) {
      const usage = await storageUsage(c.req.url).catch(() => null);
      if (usage && !usage.ok && STORAGE_OFF.has(usage.code)) {
        return c.json(problem('storage_unavailable', "Files need storage. The site owner adds it on the dashboard's Storage page."), 503);
      }
      if (usage?.ok) {
        const u = usage.data;
        maxFileBytes = Math.min(maxFileBytes, u.maxFileBytes || maxFileBytes);
        if (u.limitBytes !== null && u.onExceed === 'block' && u.usedBytes + bytes > u.limitBytes) {
          return c.json(problem('storage_full', 'These files do not fit in the storage left. Delete files or ask the site owner for more storage.'), 507);
        }
      }
      // Storage unreachable: each upload asks again and says why it failed.
    } else if (!import.meta.env.DEV) {
      return c.json(problem('storage_unavailable', "Files need storage. The site owner adds it on the dashboard's Storage page."), 503);
    }
    return c.json({maxFileBytes, limits: {files: FILE_IMPORT_LIMITS.files, totalBytes: FILE_IMPORT_LIMITS.totalBytes}});
  })

  .post('/boards/:id/import/files', fileBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const boardId = idOf(c.req.param('id'));
    if (!boardId) return notFound(c, 'board');
    const [access, demo] = await Promise.all([boardAccess(db, boardId, userId), isDemoViewer(c)]);
    if (!access) return notFound(c, 'board');
    if (!access.canWrite) return forbidden(c);
    if (demo) return refuseDemo(c);
    if (access.archived) return c.json(problem('board_archived', 'This board is archived.'), 409);
    const {workspaceId} = access;
    const body = c.req.valid('json') as FileBody;
    // Side by side: the hourly budget, the plan, this person's import record, the card that import made, the file's row.
    const [limit, ent, record, card, existing] = await Promise.all([
      softCheck(userId, 'import-file', FILES_PER_HOUR, 3600),
      getEntitlements(db, workspaceId),
      startRecord(db, userId, body.importId),
      db.card.findFirst({where: {workspaceId, boardId, importId: body.importId, externalId: body.ext, archivedAt: null}, select: {id: true}}),
      db.attachment.findFirst({where: {workspaceId, importId: body.importId, importFile: body.key}, select: {id: true, ready: true, cardId: true}}),
    ]);
    if (!ent) return notFound(c, 'board');
    if (ent.readOnly) return c.json(problem('workspace_read_only', 'This workspace is read-only until its plan limits are fixed.'), 409);
    const meta = record ? readMeta(record.meta) : null;
    if (!meta || meta.boardId !== boardId || meta.workspaceId !== workspaceId) return notFound(c, 'import');
    if (!card) return notFound(c, 'card');
    // Already attached by this import (a retry): nothing to upload.
    if (existing?.ready && existing.cardId === card.id) return c.json({attachmentId: existing.id, done: true});
    if (body.size > ent.limits.maxFileBytes) return c.json(problem('file_too_large', "That file is over your plan's file size limit."), 413);
    if (limit.limited) return c.json(problem('rate_limited', 'You imported many files in the last hour. Try again later.'), 429);

    // An earlier try of this file that never finished: its row goes (the stored file through the file_deletions outbox).
    if (existing) await db.attachment.deleteMany({where: {id: existing.id, workspaceId, importId: body.importId, ready: false}});
    const since = new Date(Date.now() - 15 * 60_000);
    // Two bounded reads (the partial unique index on (import_id, import_file); attachments (card_id)): this import's
    // files so far, and the card's attachments (stopped at the cap).
    const [[totals], [onCard]] = await Promise.all([
      db.$queryRaw<{n: number; bytes: bigint; unfinished: number}[]>`
        SELECT count(*)::int AS n, coalesce(sum(size), 0)::bigint AS bytes,
               count(*) FILTER (WHERE NOT ready AND created_at > ${since})::int AS unfinished
        FROM attachments WHERE import_id = ${body.importId} AND workspace_id = ${workspaceId}`,
      db.$queryRaw<{n: number}[]>`
        SELECT count(*)::int AS n FROM (
          SELECT 1 FROM attachments WHERE workspace_id = ${workspaceId} AND card_id = ${card.id} AND ready LIMIT ${ATTACHMENTS_PER_CARD}
        ) t`,
    ]);
    if (totals!.n >= FILE_IMPORT_LIMITS.files) return c.json(problem('import_files_too_many', `An import takes at most ${FILE_IMPORT_LIMITS.files.toLocaleString('en')} files.`), 409);
    if (Number(totals!.bytes) + body.size > FILE_IMPORT_LIMITS.totalBytes) return tooBig(c);
    if (onCard!.n >= ATTACHMENTS_PER_CARD) return c.json(problem('limit_reached', `A card holds up to ${ATTACHMENTS_PER_CARD} attachments.`), 409);
    if (totals!.unfinished >= UNFINISHED_PER_IMPORT) return c.json(problem('rate_limited', 'Too many uploads at once. Wait a moment and try again.'), 429);

    const grant = await createUpload(c.req.url, {name: body.name, contentType: body.contentType, size: body.size}); // private by default
    if (!grant.ok) {
      const status = grant.status === 402 ? 402 : grant.status >= 500 ? 503 : 400;
      return c.json(problem(grant.code, grant.message), status);
    }
    let row: {id: number};
    try {
      row = await db.attachment.create({
        data: {
          workspaceId,
          cardId: card.id,
          fileId: grant.data.file.id,
          name: body.name,
          contentType: body.contentType,
          size: body.size,
          ready: false,
          uploadedBy: userId,
          importId: body.importId,
          importFile: body.key,
        },
        select: {id: true},
      });
    } catch (error) {
      // The same file sent twice at once: the unique index keeps one; the other try is told to wait (its grant is never
      // completed, so the platform drops it within the hour).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return c.json(problem('import_file_busy', 'This file is already being uploaded. Try again in a moment.'), 409);
      }
      throw error;
    }
    await limit.record();
    return c.json({attachmentId: row.id, upload: grant.data.upload}, 201);
  });
