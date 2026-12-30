import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {type PrismaClient} from '../../generated/prisma/client';
import {bumpRev} from '../board-rev';
import {seatFilter} from '../card-board-move';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {completeUpload, createUpload, deleteFile, fileUrl} from '../files';
import {getEntitlements, forgetEntitlements} from '../entitlements';
import {addWatcher} from '../card-watch';
import {boardAccess, notFound, boardReachable} from '../workspaces';
import {isEmoji} from '../emoji';
import {HEX_RE, idOf, invalid, likeEscape, objectOf, queryText, textField, type FieldError} from '../validation';
import {notifyAfterResponse, type WithExecutionCtx} from '../after-response';
import {type CoverColor, isCoverColor} from '../../lib/card-cover';
import {Gone, IMAGE_COVER_TYPES, LIMITS, MAX_EMOJI_PER_COMMENT, addChecklist, addChecklistItems, addComment, assign, atomically, attachmentCols, attachmentRow, attachmentShape, cardComments, cardCtx, cardDetail, cardLabel, commentCols, commentReactions, commentShape, completeAttachment, eligible, errAt, finish, finishLate, itemRow, labelShape, mentionIds, nameable, namesOf, parseChecklistItemPatch, parseChecklistItems, parseDetails, parseNewComment, parseTitle, patchChecklistItem, patchDetails, refused, send, startAttachmentUpload, uploadInput, viaCard, type Parsed} from '../services/card-detail';

/**
 * Phase 2: everything inside a card. Mounted ONCE at `/` in `app.ts`.
 *
 *   GET    /cards/:id/detail                    the whole panel in one answer (SPEC §13: 4 round trips)
 *   PATCH  /cards/:id/details                   title, description, priority, estimate, start, due, done
 *   GET    /cards/:id/activity?before=          the card's history (keyset on id)
 *   GET    /cards/:id/people?q=                 who can be assigned or @mentioned (names only, 20)
 *   POST   /boards/:id/labels   PATCH|DELETE /labels/:id     board labels (any colour)
 *   PUT|DELETE /cards/:id/labels/:labelId       put a label on / take it off a card
 *   PUT|DELETE /cards/:id/members/:userId       assign / unassign
 *   PUT|DELETE /cards/:id/watch                 follow / stop following the card (your own; reading it is enough)
 *   POST   /cards/:id/checklists   PATCH|DELETE /checklists/:id   POST /checklists/:id/items
 *   PATCH|DELETE /checklist-items/:id           text, done, assigneeId, dueDate; counters follow in the same transaction
 *   GET|POST /cards/:id/comments   PATCH|DELETE /comments/:id
 *   POST   /cards/:id/attachments/link          a web link
 *   POST   /cards/:id/attachments/upload        step 1 of files.md (createUpload)
 *   POST   /attachments/:id/complete            step 3 (completeUpload, quota, counters)
 *   GET    /attachments/:id/view?download=1     access check, then a 5-minute link
 *   PATCH|DELETE /attachments/:id               rename / remove      PUT /cards/:id/cover
 *
 * Same rules as boards.ts: ids in URLs only SELECT; the visitor's workspace membership is IN the first query
 * (`cardCtx`), a card of another workspace answers 404; every write carries `workspace_id` and `board_id` in its
 * `where`, runs in ONE transaction that bumps `boards.rev`, stamps `cards.updated_rev`, moves the counters on the
 * card (checklist, comments, attachments) and writes an `activity` row. Output only through `select`.
 */

/** Types the browser may show inline from a file link. Everything else (SVG, HTML, text, JSON...) is always a download. */
const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'application/pdf']);

export const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

/** The card core moved to services/card-detail.ts (item 21); re-exported for the routes that import it from here. */
export {atomically, bumpRev, cardCtx, dateOnly, eligible, errAt, finish, finishLate, Gone, refused, send, seatFilter, uploadInput, VOTERS_SHOWN, REMIND_MINUTES} from '../services/card-detail';
export type {Ctx, Parsed} from '../services/card-detail';

/* ------------------------------------------------------------ validation */

export const body = <T>(parse: (v: Record<string, unknown>) => Parsed<T>) =>
  validator('json', (value, c) => {
    const v = objectOf(value);
    if (!v) return invalid(c, {});
    const result = parse(v);
    return result.ok ? result.value : invalid(c, result.errors);
  });

export const hexOf = (v: unknown) => (typeof v === 'string' && HEX_RE.test(v) ? v.toUpperCase() : null);
export const badHex: FieldError = {code: 'invalid_hex', message: 'Use a colour like #5B5BD6.'};

const labelBody = (partial: boolean) =>
  body(v => {
    const errors: Record<string, FieldError> = {};
    const out: {name?: string; colorHex?: string} = {};
    if (!partial || v.name !== undefined) {
      const name = textField(v.name ?? '', 0, 40);
      if (name.ok) out.name = name.value;
      else errors.name = name.error;
    }
    if (!partial || v.colorHex !== undefined) {
      const hex = hexOf(v.colorHex);
      if (hex) out.colorHex = hex;
      else errors.colorHex = badHex;
    }
    if (Object.keys(errors).length) return {ok: false, errors};
    if (!Object.keys(out).length) return errAt('name', {code: 'required', message: 'Nothing to change.'});
    return {ok: true, value: out};
  });

const emojiBody = validator('json', (value, c) => {
  const v = objectOf(value);
  if (!isEmoji(v?.emoji)) return invalid(c, {emoji: {code: 'invalid', message: 'Choose an emoji.'}});
  return {emoji: v!.emoji as string};
});

const commentBody = body(v => {
  const text = textField(v.body, 1, 5000);
  if (!text.ok) return errAt('body', text.error);
  const mentions = mentionIds(v.mentions);
  if (!mentions.ok) return mentions;
  return {ok: true, value: {body: text.value, mentions: mentions.value}};
});

const linkBody = body(v => {
  const raw = typeof v.url === 'string' ? v.url.trim() : '';
  let url: URL | null = null;
  try {
    url = raw.length > 0 && raw.length <= 500 ? new URL(raw) : null;
  } catch {
    url = null;
  }
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    return errAt('url', {code: 'invalid', message: 'Enter a web address starting with https://.'});
  }
  let name = '';
  if (v.name !== undefined && v.name !== null && v.name !== '') {
    const t = textField(v.name, 1, 200);
    if (!t.ok) return errAt('name', t.error);
    name = t.value;
  }
  return {ok: true, value: {url: url.toString().slice(0, 500), name: name || url.hostname.slice(0, 200)}};
});

const uploadBody = body(uploadInput);

const renameBody = body(v => {
  const t = textField(v.name, 1, 200);
  return t.ok ? {ok: true, value: {name: t.value.replace(/[\\/"\u0000-\u001f\u007f]/g, '_')}} : errAt('name', t.error);
});

/**
 * The card's cover, exactly one of: `{attachmentId}` an image on the card, `{color, full?}` a colour cover
 * (src/lib/card-cover.ts), or `{attachmentId: null}` / `{color: null}` no cover. One cover at a time
 * (docs/product/features/card-covers-aging.md).
 */
type CoverInput = {kind: 'none'} | {kind: 'image'; attachmentId: number} | {kind: 'color'; color: CoverColor; full: boolean};
const coverBody = body(v => {
  const hasImage = v.attachmentId !== undefined;
  const hasColor = v.color !== undefined;
  if (hasImage === hasColor) return errAt('color', {code: 'invalid', message: 'Pick one cover: a colour or an image.'});
  if (hasImage) {
    if (v.full !== undefined) return errAt('full', {code: 'invalid', message: 'Only a colour cover can fill the card.'});
    if (v.attachmentId === null) return {ok: true, value: {kind: 'none'} as CoverInput};
    const id = typeof v.attachmentId === 'number' && Number.isSafeInteger(v.attachmentId) && v.attachmentId > 0 && v.attachmentId <= 2_147_483_647 ? v.attachmentId : null;
    return id ? {ok: true, value: {kind: 'image', attachmentId: id} as CoverInput} : errAt('attachmentId', {code: 'invalid', message: 'Pick an image attachment.'});
  }
  if (v.color === null) {
    if (v.full !== undefined) return errAt('full', {code: 'invalid', message: 'Only a colour cover can fill the card.'});
    return {ok: true, value: {kind: 'none'} as CoverInput};
  }
  if (!isCoverColor(v.color)) return errAt('color', {code: 'invalid', message: 'Pick a colour from the list.'});
  if (v.full !== undefined && typeof v.full !== 'boolean') return errAt('full', {code: 'invalid', message: 'Choose on or off.'});
  return {ok: true, value: {kind: 'color', color: v.color, full: v.full === true} as CoverInput};
});

const detailsBody = body(parseDetails);
const titleBody = body(parseTitle);
const itemsBody = body(parseChecklistItems);
const itemPatchBody = body(parseChecklistItemPatch);
const newCommentBody = body(parseNewComment);
const pageQuery = validator('query', value => ({
  before: typeof value.before === 'string' ? value.before : '',
  q: queryText(value.q, 80),
}));

/* ------------------------------------------------------------------ routes */

export const cardDetailRoutes = new Hono()
  .get('/cards/:id/detail', withViewer, requireAuth, withDb, noStore, async c => cardDetail(c, idOf(c.req.param('id'))))

  /* ---- the card's own fields ---- */
  .patch('/cards/:id/details', detailsBody, withViewer, requireAuth, withDb, noStore, async c => patchDetails(c, idOf(c.req.param('id')), c.req.valid('json')))

  /* ---- follow a card: this person's own flag, so reading the card is enough (like a lane's watch) ---- */
  .put('/cards/:id/watch', withViewer, requireAuth, withDb, noStore, async c => {
    const ctx = await cardCtx(c.var.db, c.var.viewer.id!, idOf(c.req.param('id')), 'read');
    if (refused(ctx)) return send(c, ctx);
    await addWatcher(c.var.db, ctx.cardId, c.var.viewer.id!);
    return c.json({watching: true});
  })

  .delete('/cards/:id/watch', withViewer, requireAuth, withDb, noStore, async c => {
    const ctx = await cardCtx(c.var.db, c.var.viewer.id!, idOf(c.req.param('id')), 'read');
    if (refused(ctx)) return send(c, ctx);
    await c.var.db.cardWatcher.deleteMany({where: {cardId: ctx.cardId, userId: c.var.viewer.id!}});
    return c.json({watching: false});
  })

  .get('/cards/:id/activity', pageQuery, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const ctx = await cardCtx(db, c.var.viewer.id!, idOf(c.req.param('id')), 'read');
    if (refused(ctx)) return send(c, ctx);
    const before = /^\d{1,18}$/.test(c.req.valid('query').before) ? BigInt(c.req.valid('query').before) : null;
    const rows = await db.activity.findMany({
      where: {workspaceId: ctx.workspaceId, cardId: ctx.cardId, ...(before === null ? {} : {id: {lt: before}})},
      orderBy: {id: 'desc'},
      take: 21,
      select: {id: true, kind: true, meta: true, actorId: true, createdAt: true},
    });
    const page = rows.slice(0, 20);
    const names = await namesOf(db, page.map(r => r.actorId));
    return c.json({
      items: page.map(r => ({id: String(r.id), kind: r.kind, meta: r.meta, actorName: r.actorId === null ? null : (names.get(r.actorId) ?? null), createdAt: r.createdAt.toISOString()})),
      next: rows.length > 20 ? String(page[page.length - 1]!.id) : null,
    });
  })

  /* ---- people: names only, at most 20, never an email ---- */
  .get('/cards/:id/people', pageQuery, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const ctx = await cardCtx(db, c.var.viewer.id!, idOf(c.req.param('id')), 'read');
    if (refused(ctx)) return send(c, ctx);
    const q = c.req.valid('query').q;
    const like = `%${likeEscape(q)}%`;
    // `nameable`: members who can see the board and guests seated on it. A guest CALLER (a board seat, no workspace
    // membership) sees only people seated on this board and the workspace's owners/admins (seatFilter's guest rule).
    const rows = await db.$queryRaw<{id: number; name: string; assigned: boolean}[]>`
      SELECT u.id, u.name, (cm.user_id IS NOT NULL) AS assigned
      FROM (${nameable(ctx)}) p
      JOIN users u ON u.id = p.user_id
      LEFT JOIN card_members cm ON cm.card_id = ${ctx.cardId} AND cm.user_id = u.id
      WHERE u.status = 'active' AND (${q}::text = '' OR u.name ILIKE ${like})
      ORDER BY u.name, u.id
      LIMIT 20`;
    return c.json({items: rows.map(r => ({id: r.id, name: r.name, assigned: r.assigned}))});
  })

  /* ---- labels (board level) ---- */
  .post('/boards/:id/labels', labelBody(false), withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    // A label belongs to a board: reach it through any live card is not possible, so resolve the board here.
    const boardId = idOf(c.req.param('id'));
    const access = boardId ? await boardAccess(c.var.db, boardId, userId) : null;
    if (!boardId || !access) return notFound(c, 'board');
    if (!access.canWrite) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    if (access.archived) return c.json(problem('board_archived', 'This board is archived.'), 409);
    const ent = await getEntitlements(c.var.db, access.workspaceId);
    if (ent?.readOnly) return c.json(problem('workspace_read_only', 'This workspace is read-only until its plan limits are fixed.'), 409);
    const input = c.req.valid('json') as {name: string; colorHex: string};
    const out = await atomically(c.var.db, async tx => {
      const rev = await bumpRev(tx, boardId, access.workspaceId);
      if ((await tx.label.count({where: {workspaceId: access.workspaceId, boardId}})) >= LIMITS.labelsPerBoard) return 'limit' as const;
      const label = await tx.label.create({data: {workspaceId: access.workspaceId, boardId, name: input.name, colorHex: input.colorHex}, select: {id: true, name: true, colorHex: true}});
      await tx.activity.create({data: {workspaceId: access.workspaceId, boardId, actorId: userId, kind: 'label.created', meta: {labelId: label.id}}});
      return {label: labelShape(label), rev: String(rev)};
    });
    if (out === 'limit') return c.json(problem('limit_reached', `A board holds up to ${LIMITS.labelsPerBoard} labels.`), 409);
    return out ? c.json(out, 201) : notFound(c, 'board');
  })

  .patch('/labels/:id', labelBody(true), withViewer, requireAuth, withDb, noStore, async c => labelWrite(c, {update: c.req.valid('json')}))
  .delete('/labels/:id', withViewer, requireAuth, withDb, noStore, async c => labelWrite(c, 'delete'))

  .put('/cards/:id/labels/:labelId', withViewer, requireAuth, withDb, noStore, async c => cardLabel(c, idOf(c.req.param('id')), idOf(c.req.param('labelId')), true))
  .delete('/cards/:id/labels/:labelId', withViewer, requireAuth, withDb, noStore, async c => cardLabel(c, idOf(c.req.param('id')), idOf(c.req.param('labelId')), false))

  /* ---- members ---- */
  .put('/cards/:id/members/:userId', withViewer, requireAuth, withDb, noStore, async c => assign(c, idOf(c.req.param('id')), idOf(c.req.param('userId')), true))
  .delete('/cards/:id/members/:userId', withViewer, requireAuth, withDb, noStore, async c => assign(c, idOf(c.req.param('id')), idOf(c.req.param('userId')), false))

  /* ---- checklists ---- */
  .post('/cards/:id/checklists', titleBody, withViewer, requireAuth, withDb, noStore, async c => addChecklist(c, idOf(c.req.param('id')), c.req.valid('json')))

  .patch('/checklists/:id', titleBody, withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const row = await c.var.db.checklist.findFirst({
      where: {id: idOf(c.req.param('id')) ?? 0, card: {board: boardReachable(userId)}},
      select: {id: true, cardId: true, workspaceId: true},
    });
    if (!row) return notFound(c, 'checklist');
    const ctx = await viaCard(c.var.db, userId, row.cardId, row.workspaceId, 'write');
    if (refused(ctx)) return send(c, ctx);
    const {title} = c.req.valid('json') as {title: string};
    const out = await atomically(c.var.db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      const {count} = await tx.checklist.updateMany({where: {id: row.id, cardId: ctx.cardId, workspaceId: ctx.workspaceId}, data: {title}});
      if (!count) throw new Gone();
      return finish(tx, ctx, userId, rev, 'checklist.renamed', {checklistId: row.id});
    });
    return out ? c.json(out) : notFound(c, 'checklist');
  })

  .delete('/checklists/:id', withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const row = await c.var.db.checklist.findFirst({
      where: {id: idOf(c.req.param('id')) ?? 0, card: {board: boardReachable(userId)}},
      select: {id: true, cardId: true, workspaceId: true},
    });
    if (!row) return notFound(c, 'checklist');
    const ctx = await viaCard(c.var.db, userId, row.cardId, row.workspaceId, 'write');
    if (refused(ctx)) return send(c, ctx);
    const out = await atomically(c.var.db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      const items = {checklistId: row.id, workspaceId: ctx.workspaceId};
      const [total, done] = await Promise.all([tx.checklistItem.count({where: items}), tx.checklistItem.count({where: {...items, doneAt: {not: null}}})]);
      const {count} = await tx.checklist.deleteMany({where: {id: row.id, cardId: ctx.cardId, workspaceId: ctx.workspaceId}});
      if (!count) throw new Gone();
      return finish(tx, ctx, userId, rev, 'checklist.deleted', {checklistId: row.id}, {checklistTotal: {decrement: total}, checklistDone: {decrement: done}});
    });
    return out ? c.json(out) : notFound(c, 'checklist');
  })

  .post('/checklists/:id/items', itemsBody, withViewer, requireAuth, withDb, noStore, async c => addChecklistItems(c, idOf(c.req.param('id')), c.req.valid('json')))

  .patch('/checklist-items/:id', itemPatchBody, withViewer, requireAuth, withDb, noStore, async c => patchChecklistItem(c, idOf(c.req.param('id')), c.req.valid('json')))

  .delete('/checklist-items/:id', withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const row = await itemRow(c.var.db, userId, idOf(c.req.param('id')));
    if (!row) return notFound(c, 'item');
    const ctx = await viaCard(c.var.db, userId, row.checklist.cardId, row.workspaceId, 'write');
    if (refused(ctx)) return send(c, ctx);
    const out = await atomically(c.var.db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      const current = await tx.checklistItem.findFirst({where: {id: row.id, workspaceId: ctx.workspaceId}, select: {doneAt: true}});
      if (!current) throw new Gone();
      await tx.checklistItem.deleteMany({where: {id: row.id, workspaceId: ctx.workspaceId}});
      return finish(tx, ctx, userId, rev, 'checklist.item_deleted', {itemId: row.id}, {
        checklistTotal: {decrement: 1},
        ...(current.doneAt ? {checklistDone: {decrement: 1}} : {}),
      });
    });
    return out ? c.json(out) : notFound(c, 'item');
  })

  /* ---- comments ---- */
  .get('/cards/:id/comments', pageQuery, withViewer, requireAuth, withDb, noStore, async c => cardComments(c, idOf(c.req.param('id')), idOf(c.req.valid('query').before)))

  .post('/cards/:id/comments', newCommentBody, withViewer, requireAuth, withDb, noStore, async c => addComment(c, idOf(c.req.param('id')), c.req.valid('json')))

  .patch('/comments/:id', commentBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const row = await commentRow(db, userId, c.req.param('id'));
    if (!row) return notFound(c, 'comment');
    // Board access first: someone with no seat on a private board gets 404 (the comment's existence stays
    // hidden); only then "not your comment" is a 403.
    const ctx = await viaCard(db, userId, row.cardId, row.workspaceId, 'write');
    if (refused(ctx)) return send(c, ctx);
    if (row.authorId !== userId) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    const input = c.req.valid('json') as {body: string; mentions: number[]};
    const wanted = (await eligible(db, ctx, input.mentions)).filter(id => id !== userId);
    const out = await atomically(db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      const had = await tx.commentMention.findMany({where: {commentId: row.id}, select: {userId: true}, take: LIMITS.mentions});
      const {count} = await tx.comment.updateMany({
        where: {id: row.id, cardId: ctx.cardId, workspaceId: ctx.workspaceId, authorId: userId},
        data: {bodyMd: input.body, editedAt: new Date()},
      });
      if (!count) throw new Gone();
      await tx.commentMention.deleteMany({where: {commentId: row.id}});
      await tx.commentMention.createMany({data: wanted.map(id => ({commentId: row.id, userId: id}))});
      const done = await finish(tx, ctx, userId, rev, 'comment.edited', {commentId: row.id});
      const comment = await tx.comment.findFirst({where: {id: row.id, workspaceId: ctx.workspaceId}, select: commentCols});
      return {...done, comment, fresh: wanted.filter(id => !had.some(h => h.userId === id))};
    });
    if (!out?.comment) return notFound(c, 'comment');
    const fresh = out.fresh;
    await notifyAfterResponse(c, db, 'mention notifications', () => [
      {userIds: fresh, input: {workspaceId: ctx.workspaceId, actorId: userId, boardId: ctx.boardId, cardId: ctx.cardId, kind: 'mentioned'}},
    ]);
    const [names, reactions] = await Promise.all([namesOf(db, [userId, ...wanted]), commentReactions(db, [row.id], userId)]);
    return c.json({card: out.card, rev: out.rev, comment: commentShape(out.comment, names, userId, reactions.get(row.id))});
  })

  .delete('/comments/:id', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const row = await commentRow(db, userId, c.req.param('id'));
    if (!row) return notFound(c, 'comment');
    const ctx = await viaCard(db, userId, row.cardId, row.workspaceId, 'remove');
    if (refused(ctx)) return send(c, ctx);
    // The author, or a board admin moderating.
    if (row.authorId !== userId && !ctx.access.canAdmin) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    const out = await atomically(db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      const {count} = await tx.comment.deleteMany({where: {id: row.id, cardId: ctx.cardId, workspaceId: ctx.workspaceId}});
      if (!count) throw new Gone();
      return finish(tx, ctx, userId, rev, 'comment.deleted', {commentId: row.id}, {commentCount: {decrement: 1}});
    });
    return out ? c.json(out) : notFound(c, 'comment');
  })

  /* ---- comment reactions (👍 = "seen"): no activity row, no notification ---- */
  .put('/comments/:id/reactions', emojiBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const row = await commentRow(db, userId, c.req.param('id'));
    if (!row) return notFound(c, 'comment');
    // Board access first (404 for no seat on a private board), then the write rules (viewer 403, read-only 409).
    const ctx = await viaCard(db, userId, row.cardId, row.workspaceId, 'write');
    if (refused(ctx)) return send(c, ctx);
    const {emoji} = c.req.valid('json');
    const kinds = await db.commentReaction.findMany({where: {commentId: row.id}, select: {emoji: true}, distinct: ['emoji'], take: MAX_EMOJI_PER_COMMENT + 1});
    if (kinds.length >= MAX_EMOJI_PER_COMMENT && !kinds.some(k => k.emoji === emoji)) {
      return c.json(problem('limit_reached', 'That comment has enough different reactions.'), 409);
    }
    // A reaction is board content: it bumps the rev and stamps the card like every card write, so a collaborator with
    // the card open sees it through the delta (CODE-3). No activity row and no notification. A repeat changes nothing.
    const out = await atomically(db, async tx => {
      const added = await tx.commentReaction.createMany({data: [{commentId: row.id, userId, emoji}], skipDuplicates: true});
      return added.count ? finishLate(tx, ctx, userId, null, null) : 'same';
    });
    if (!out) return notFound(c, 'comment');
    const reactions = (await commentReactions(db, [row.id], userId)).get(row.id) ?? [];
    return c.json(out === 'same' ? {reactions} : {reactions, card: out.card, rev: out.rev});
  })

  .delete('/comments/:id/reactions', emojiBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const row = await commentRow(db, userId, c.req.param('id'));
    if (!row) return notFound(c, 'comment');
    // Taking your own reaction back frees space: allowed in a read-only workspace, like deleting your comment.
    const ctx = await viaCard(db, userId, row.cardId, row.workspaceId, 'remove');
    if (refused(ctx)) return send(c, ctx);
    const {emoji} = c.req.valid('json');
    // As adding one (CODE-3): the rev and the card stamp move only when a reaction was really taken back.
    const out = await atomically(db, async tx => {
      const removed = await tx.commentReaction.deleteMany({where: {commentId: row.id, userId, emoji}});
      return removed.count ? finishLate(tx, ctx, userId, null, null) : 'same';
    });
    if (!out) return notFound(c, 'comment');
    const reactions = (await commentReactions(db, [row.id], userId)).get(row.id) ?? [];
    return c.json(out === 'same' ? {reactions} : {reactions, card: out.card, rev: out.rev});
  })

  /* ---- attachments: links, then real files (docs/agent/files.md) ---- */
  .post('/cards/:id/attachments/link', linkBody, withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await cardCtx(c.var.db, userId, idOf(c.req.param('id')), 'write');
    if (refused(ctx)) return send(c, ctx);
    const {url, name} = c.req.valid('json') as {url: string; name: string};
    const out = await atomically(c.var.db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      if ((await tx.attachment.count({where: {workspaceId: ctx.workspaceId, cardId: ctx.cardId, ready: true}})) >= LIMITS.attachmentsPerCard) return 'limit' as const;
      const row = await tx.attachment.create({
        data: {workspaceId: ctx.workspaceId, cardId: ctx.cardId, url, name, ready: true, uploadedBy: userId},
        select: attachmentCols,
      });
      const done = await finish(tx, ctx, userId, rev, 'attachment.added', {attachmentId: row.id, kind: 'link'}, {attachmentCount: {increment: 1}});
      return {...done, row};
    });
    if (out === 'limit') return c.json(problem('limit_reached', `A card holds up to ${LIMITS.attachmentsPerCard} attachments.`), 409);
    if (!out) return notFound(c, 'card');
    return c.json({card: out.card, rev: out.rev, attachment: attachmentShape(out.row, new Map([[userId, '']]), null, userId)}, 201);
  })

  // Step 1: checks (type, plan file size, caps), asks the platform for a one-time URL, records an unfinished row.
  .post('/cards/:id/attachments/upload', uploadBody, withViewer, requireAuth, withDb, noStore, async c => startAttachmentUpload(c, idOf(c.req.param('id')), c.req.valid('json')))

  // Step 3: the bytes are stored; confirm, count the bytes used (no storage limit on any plan), bump counters.
  .post('/attachments/:id/complete', withViewer, requireAuth, withDb, noStore, async c => completeAttachment(c, idOf(c.req.param('id'))))

  // Show or download: access first, then a short link. Never a saved link.
  .get('/attachments/:id/view', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const row = await attachmentRow(db, userId, idOf(c.req.param('id')));
    if (!row || !row.fileId || !row.ready || row.cardId === null) return notFound(c, 'file');
    const ctx = await viaCard(db, userId, row.cardId, row.workspaceId, 'read');
    if (refused(ctx)) return send(c, ctx);
    const download = c.req.query('download') === '1' || !INLINE_TYPES.has(row.contentType);
    const link = await fileUrl(c.req.url, row.fileId, {expiresIn: 300, download});
    if (!link.ok) return c.json(problem(link.code, link.message), 400);
    // Shown inline (card covers: one per card on every board render): this browser may reuse the redirect for a minute,
    // as with the board background. The link lasts 5; someone who loses access stops seeing the file within minutes.
    if (!download) c.header('Cache-Control', 'private, max-age=60');
    return c.redirect(link.data.url, 302);
  })

  .patch('/attachments/:id', renameBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const row = await attachmentRow(db, userId, idOf(c.req.param('id')));
    if (!row || row.cardId === null) return notFound(c, 'file');
    const ctx = await viaCard(db, userId, row.cardId, row.workspaceId, 'write');
    if (refused(ctx)) return send(c, ctx);
    // Like delete: the uploader, or a board admin (a colleague cannot relabel someone else's file or link).
    if (row.uploadedBy !== userId && !ctx.access.canAdmin) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    const {name} = c.req.valid('json') as {name: string};
    const out = await atomically(db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      const {count} = await tx.attachment.updateMany({where: {id: row.id, cardId: ctx.cardId, workspaceId: ctx.workspaceId}, data: {name}});
      if (!count) throw new Gone();
      return finish(tx, ctx, userId, rev, 'attachment.renamed', {attachmentId: row.id});
    });
    return out ? c.json({...out, name}) : notFound(c, 'file');
  })

  .delete('/attachments/:id', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const row = await attachmentRow(db, userId, idOf(c.req.param('id')));
    if (!row || row.cardId === null) return notFound(c, 'file');
    const ctx = await viaCard(db, userId, row.cardId, row.workspaceId, 'remove');
    if (refused(ctx)) return send(c, ctx);
    // The uploader, or a board admin.
    if (row.uploadedBy !== userId && !ctx.access.canAdmin) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    const out = await atomically(db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      // Re-read under the board lock: a concurrent "complete" may have flipped `ready` since the read above.
      const live = await tx.attachment.findFirst({where: {id: row.id, cardId: ctx.cardId, workspaceId: ctx.workspaceId}, select: {ready: true, size: true, fileId: true}});
      if (!live) throw new Gone();
      const {count} = await tx.attachment.deleteMany({where: {id: row.id, cardId: ctx.cardId, workspaceId: ctx.workspaceId}});
      if (!count) throw new Gone();
      if (live.ready && live.fileId) {
        // storage_used_bytes is given back by the attachments AFTER DELETE trigger (account deletion migration).
        // A removed file can no longer be the cover.
        await tx.card.updateMany({where: {id: ctx.cardId, workspaceId: ctx.workspaceId, coverFileId: live.fileId}, data: {coverFileId: null}});
      }
      return finish(tx, ctx, userId, rev, 'attachment.removed', {attachmentId: row.id}, live.ready ? {attachmentCount: {decrement: 1}} : {});
    });
    if (!out) return notFound(c, 'file');
    forgetEntitlements(db, ctx.workspaceId);
    if (row.fileId) {
      const gone = await deleteFile(c.req.url, row.fileId);
      if (!gone.ok) console.error(`card-detail: file ${row.fileId} not deleted: ${gone.code}`);
    }
    return c.json(out);
  })

  .put('/cards/:id/cover', coverBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const ctx = await cardCtx(db, userId, idOf(c.req.param('id')), 'write');
    if (refused(ctx)) return send(c, ctx);
    const input = c.req.valid('json') as CoverInput;
    const attachmentId = input.kind === 'image' ? input.attachmentId : null;
    const out = await atomically(db, async tx => {
      let fileId: string | null = null;
      if (input.kind === 'image') {
        const file = await tx.attachment.findFirst({
          where: {id: input.attachmentId, workspaceId: ctx.workspaceId, cardId: ctx.cardId, ready: true, fileId: {not: null}},
          select: {fileId: true, contentType: true},
        });
        if (!file || !IMAGE_COVER_TYPES.has(file.contentType)) return 'image' as const;
        fileId = file.fileId;
      }
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      // One cover at a time: an image clears the colour, a colour clears the image, "none" clears both.
      const color = input.kind === 'color' ? input.color : null;
      const full = input.kind === 'color' && input.full;
      const meta = input.kind === 'color' ? {color, full} : {attachmentId};
      return finish(tx, ctx, userId, rev, 'card.cover', meta, {coverFileId: fileId, coverColor: color, coverFull: full});
    });
    if (out === 'image') return invalid(c, {attachmentId: {code: 'invalid', message: 'Pick an image attachment.'}});
    return out ? c.json({...out, coverAttachmentId: attachmentId}) : notFound(c, 'card');
  });

/* ------------------------------------------------------- shared handlers */

type Req = WithExecutionCtx & {
  var: {db: PrismaClient; viewer: {id?: number | null}};
  req: {param: (name: string) => string; url: string};
  json: (body: unknown, status?: 201 | 403 | 404 | 409 | 422 | 429) => Response;
};

const commentRow = (db: PrismaClient, userId: number, raw: string) =>
  db.comment.findFirst({
    where: {id: idOf(raw) ?? 0, card: {board: boardReachable(userId)}},
    select: {id: true, cardId: true, workspaceId: true, authorId: true},
  });

/**
 * Edit or delete a board label. The label only selects its board; board access decides. An edit carries the body its
 * route's validator returned (typed), so this helper can never run on an unvalidated body (CODE-8).
 */
async function labelWrite(c: Req, change: {update: {name?: string; colorHex?: string}} | 'delete') {
  const action = change === 'delete' ? 'delete' : 'update';
  const db = c.var.db;
  const userId = c.var.viewer.id!;
  const label = await db.label.findFirst({
    where: {id: idOf(c.req.param('id')) ?? 0, board: boardReachable(userId)},
    select: {id: true, boardId: true, workspaceId: true},
  });
  const access = label ? await boardAccess(db, label.boardId, userId) : null;
  if (!label || !access || access.workspaceId !== label.workspaceId) return notFound(c, 'label');
  if (!access.canWrite) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
  if (access.archived) return c.json(problem('board_archived', 'This board is archived.'), 409);
  if (action === 'update') {
    const ent = await getEntitlements(db, access.workspaceId);
    if (ent?.readOnly) return c.json(problem('workspace_read_only', 'This workspace is read-only until its plan limits are fixed.'), 409);
  }
  const input = change === 'delete' ? {} : change.update;
  const out = await atomically(db, async tx => {
    const rev = await bumpRev(tx, label.boardId, label.workspaceId);
    const where = {id: label.id, boardId: label.boardId, workspaceId: label.workspaceId};
    // The cards that carry this label are re-stamped with the new rev: other open boards learn a renamed, recoloured or
    // deleted label through the delta, which only lists changed cards. Bounded just past the delta cap, so a label on
    // a huge number of cards ends in `truncated` (the client reloads) instead of a long write.
    await tx.$executeRaw`
      UPDATE cards SET updated_rev = ${rev}::bigint
      WHERE id IN (
        SELECT cl.card_id FROM card_labels cl JOIN cards k ON k.id = cl.card_id
        WHERE cl.label_id = ${label.id}::int AND k.board_id = ${label.boardId}::int AND k.workspace_id = ${label.workspaceId}::int
        LIMIT 400)`;
    if (action === 'update') await tx.label.updateMany({where, data: input});
    else await tx.label.deleteMany({where});
    await tx.activity.create({
      data: {workspaceId: label.workspaceId, boardId: label.boardId, actorId: userId, kind: action === 'update' ? 'label.updated' : 'label.deleted', meta: {labelId: label.id}},
    });
    const fresh = action === 'update' ? await tx.label.findFirst({where, select: {id: true, name: true, colorHex: true}}) : null;
    return {rev: String(rev), label: fresh ? labelShape(fresh) : null};
  });
  return out ? c.json(out) : notFound(c, 'label');
}

