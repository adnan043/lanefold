import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';
import {generateKeyBetween} from 'fractional-indexing';

import {dropNotificationsForPrivateBoard} from '../notification-cleanup';

import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {faceExtras, foldFaces} from '../card-faces';
import {mirrorRows, mirrorSourceIds, mirrorsOut} from '../card-links';
import {parentsOfChanged} from '../sub-cards';
import {boardLimitMessage, boardLimitReached, getEntitlements} from '../entitlements';
import {ownedWorkspaceCapReached, workspaceCapMessage} from '../workspace-cap';
import {bumpRev} from '../board-rev';
import {keysAtEnd} from '../position-keys';
import {boardAccess, membership, notFound, rankOf} from '../workspaces';
import {bgImageUrl} from '../bg-image';
import {HEX_RE, idOf, intField, invalid, objectOf, textField, type FieldError} from '../validation';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {BOARDS_PER_HOUR, CHANGES_CAP, MAX_LANES, StaleMove, archiveCard, boardCapReached, boardCols, boardFor, cardCols, cardShape, createCards, getBoard, keyAfter, laneCards, laneCols, laneFinder, laneFor, laneShape, listBoards, listWorkspaces, moveCard, patchCard, rebalance, refused, stale, writeTx} from '../services/boards';

/**
 * Phase 1: workspaces (mine, create), boards, lanes and cards. Mounted ONCE at `/` in `app.ts`.
 *
 *   GET  /workspaces                           my workspaces (switcher)
 *   POST /workspaces                           create one (I become its owner)
 *   GET  /workspaces/:id/boards?before=        boards I may see (keyset on id, 30 a page)
 *   POST /workspaces/:id/boards                create a board (member and up)
 *   GET  /boards/:id                           board + lanes + first 15 cards per lane (SPEC §13)
 *   PATCH /boards/:id                          name, visibility, background, archive (board admin)
 *   PUT|DELETE /boards/:id/star                star / unstar for me
 *   PUT  /boards/:id/watch {watching}          watch the board (every card's changes in my bell) or stop, for me
 *   GET  /boards/:id/rev                       one tiny read: the board's revision (SPEC §8)
 *   GET  /boards/:id/changes?since=            the poll: lanes and cards changed after `since`, and cards that left for
 *                                              another board (`removed`); an empty delta from the access read alone
 *                                              when nothing changed
 *   POST /boards/:id/lanes                     add a lane (at the end)
 *   PATCH /lanes/:id   POST /lanes/:id/move   POST /lanes/:id/archive
 *   GET  /lanes/:id/cards?after=               one lane's next cards (keyset on position, id)
 *   POST /lanes/:id/cards                      add 1 to 20 cards (multi-line paste)
 *   PATCH /cards/:id   POST /cards/:id/move    POST /cards/:id/archive|restore
 *
 * Access: ids in URLs only SELECT. `boardAccess()` (workspaces.ts) puts the visitor's workspace membership
 * IN its query; a board, lane or card of a workspace they are not in answers 404, exactly like a missing one.
 * Every write also carries `workspace_id` and `board_id` in its `where`. Positions are fractional-indexing
 * keys computed HERE from a neighbour id (the client never sends a key). Every write transaction bumps
 * `boards.rev` and stamps `updated_rev` on the rows it changes; archive instead of delete, so deltas see it.
 */

const MAX_NEW_CARDS = 20;
const VISIBILITIES = ['private', 'workspace', 'public'] as const;
/** `image` (an uploaded photo, `routes/board-background.ts`) only on an edit, and only once the board has one. */
const BG_KINDS = ['color', 'gradient', 'pattern', 'image'] as const;
const BG_PATTERNS = ['none', 'dots', 'grid', 'lines'] as const;
const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;

export const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

function slugOf(name: string): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_-]+/g, '-')
      .slice(0, 40) || 'workspace';
  const rand = crypto.getRandomValues(new Uint8Array(4));
  return `${base}-${[...rand].map(b => b.toString(16).padStart(2, '0')).join('')}`;
}

/* ------------------------------------------------------------ validation */

const fieldFail = (errors: Record<string, FieldError>) => errors;

const dateOnly = (v: unknown): {ok: true; value: Date | null} | {ok: false} => {
  if (v === null) return {ok: true, value: null};
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return {ok: false};
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? {ok: false} : {ok: true, value: d};
};

const hexOf = (v: unknown) => (typeof v === 'string' && HEX_RE.test(v) ? v.toUpperCase() : null);

const cursorQuery = validator('query', value => ({
  before: typeof value.before === 'string' ? value.before : '',
  after: typeof value.after === 'string' ? value.after : '',
  since: typeof value.since === 'string' ? value.since : '',
}));

type NewWorkspace = {name: string};
const workspaceBody = validator('json', (value, c) => {
  const body = objectOf(value);
  const name = textField(body?.name, 1, 80);
  if (!name.ok) return invalid(c, fieldFail({name: name.error}));
  return {name: name.value} satisfies NewWorkspace;
});

type NewBoard = {
  name: string;
  visibility: string;
  bgKind: string;
  bgColor1?: string;
  bgColor2?: string;
  bgAngle?: number;
  bgPattern?: string;
  /** Edit only: show card numbers on the board's cards. */
  cardNumbers?: boolean;
  /** Edit only: card aging (cards that sit in one list fade). */
  cardAging?: boolean;
  /** Edit only: voting on cards (docs/product/features/card-voting.md). */
  voting?: boolean;
  lanes: string[];
};

/** Create (`partial = false`) or edit (`partial = true`) a board. Background fields are optional in both. */
function boardBody(partial: boolean) {
  return validator('json', (value, c) => {
    const v = objectOf(value);
    if (!v) return invalid(c, {name: {code: 'required', message: 'Enter a name.'}});
    const errors: Record<string, FieldError> = {};
    const out: Partial<NewBoard> & {archived?: boolean} = {};
    if (!partial || v.name !== undefined) {
      const name = textField(v.name, 1, 80);
      if (name.ok) out.name = name.value;
      else errors.name = name.error;
    }
    if (v.visibility !== undefined) {
      if (typeof v.visibility === 'string' && (VISIBILITIES as readonly string[]).includes(v.visibility)) out.visibility = v.visibility;
      else errors.visibility = {code: 'invalid', message: 'Choose private, workspace or public.'};
    }
    if (v.bgKind !== undefined) {
      if (typeof v.bgKind === 'string' && (BG_KINDS as readonly string[]).includes(v.bgKind) && (partial || v.bgKind !== 'image')) out.bgKind = v.bgKind;
      else errors.bgKind = {code: 'invalid', message: 'Choose a colour or a gradient.'};
    }
    for (const key of ['bgColor1', 'bgColor2'] as const) {
      if (v[key] === undefined) continue;
      const hex = hexOf(v[key]);
      if (hex) out[key] = hex;
      else errors[key] = {code: 'invalid', message: 'Use a colour like #5B5BD6.'};
    }
    if (v.bgAngle !== undefined) {
      const angle = intField(v.bgAngle, 0, 360);
      if (angle.ok) out.bgAngle = angle.value;
      else errors.bgAngle = angle.error;
    }
    if (v.bgPattern !== undefined) {
      if (typeof v.bgPattern === 'string' && (BG_PATTERNS as readonly string[]).includes(v.bgPattern)) out.bgPattern = v.bgPattern;
      else errors.bgPattern = {code: 'invalid', message: 'Unknown pattern.'};
    }
    if (partial && v.cardNumbers !== undefined) {
      if (typeof v.cardNumbers === 'boolean') out.cardNumbers = v.cardNumbers;
      else errors.cardNumbers = {code: 'invalid', message: 'Choose on or off.'};
    }
    if (partial && v.cardAging !== undefined) {
      if (typeof v.cardAging === 'boolean') out.cardAging = v.cardAging;
      else errors.cardAging = {code: 'invalid', message: 'Choose on or off.'};
    }
    if (partial && v.voting !== undefined) {
      if (typeof v.voting === 'boolean') out.voting = v.voting;
      else errors.voting = {code: 'invalid', message: 'Choose on or off.'};
    }
    if (partial && v.archived !== undefined) {
      if (typeof v.archived === 'boolean') out.archived = v.archived;
      else errors.archived = {code: 'invalid', message: 'Use true or false.'};
    }
    if (!partial && v.lanes !== undefined) {
      if (Array.isArray(v.lanes) && v.lanes.length <= 10) {
        const names: string[] = [];
        for (const item of v.lanes) {
          const n = textField(item, 1, 80);
          if (n.ok) names.push(n.value);
          else errors.lanes = n.error;
        }
        out.lanes = names;
      } else errors.lanes = {code: 'out_of_range', message: 'Use up to 10 lists.'};
    }
    if (Object.keys(errors).length) return invalid(c, errors);
    return partial ? out : ({visibility: 'workspace', bgKind: 'color', lanes: [], ...out} as NewBoard);
  });
}

const laneBody = (partial: boolean) =>
  validator('json', (value, c) => {
    const v = objectOf(value);
    if (!v) return invalid(c, {name: {code: 'required', message: 'Enter a name.'}});
    const errors: Record<string, FieldError> = {};
    const out: {name?: string; colorHex?: string | null; wipLimit?: number | null; collapsed?: boolean} = {};
    if (!partial || v.name !== undefined) {
      const name = textField(v.name, 1, 80);
      if (name.ok) out.name = name.value;
      else errors.name = name.error;
    }
    if (v.colorHex !== undefined) {
      if (v.colorHex === null) out.colorHex = null;
      else {
        const hex = hexOf(v.colorHex);
        if (hex) out.colorHex = hex;
        else errors.colorHex = {code: 'invalid', message: 'Use a colour like #5B5BD6.'};
      }
    }
    if (v.wipLimit !== undefined) {
      if (v.wipLimit === null) out.wipLimit = null;
      else {
        const wip = intField(v.wipLimit, 1, 999);
        if (wip.ok) out.wipLimit = wip.value;
        else errors.wipLimit = wip.error;
      }
    }
    if (v.collapsed !== undefined) {
      if (typeof v.collapsed === 'boolean') out.collapsed = v.collapsed;
      else errors.collapsed = {code: 'invalid', message: 'Use true or false.'};
    }
    if (Object.keys(errors).length) return invalid(c, errors);
    return out;
  });

/** Where to put something: right after sibling `afterId`, or first when null. */
const moveBody = (withLane: boolean) =>
  validator('json', (value, c) => {
    const v = objectOf(value);
    // Reject, don't repair (security.md A05): a body that is not a JSON object never moves anything to the start.
    if (!v) return invalid(c, {afterId: {code: 'invalid', message: 'Send the position as a JSON object.'}});
    const errors: Record<string, FieldError> = {};
    let afterId: number | null = null;
    if (v.afterId !== null && v.afterId !== undefined) {
      if (typeof v.afterId === 'number' && Number.isSafeInteger(v.afterId) && v.afterId > 0 && v.afterId <= 2_147_483_647) afterId = v.afterId;
      else errors.afterId = {code: 'invalid', message: 'Unknown position.'};
    }
    let laneId = 0;
    if (withLane) {
      if (typeof v.laneId === 'number' && Number.isSafeInteger(v.laneId) && v.laneId > 0) laneId = v.laneId;
      else errors.laneId = {code: 'required', message: 'Choose a list.'};
    }
    if (Object.keys(errors).length) return invalid(c, errors);
    return {afterId, laneId};
  });

const newCardsBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const raw = Array.isArray(v?.titles) ? v.titles : [v?.title];
  if (raw.length < 1 || raw.length > MAX_NEW_CARDS) {
    return invalid(c, {title: {code: 'out_of_range', message: `Add 1 to ${MAX_NEW_CARDS} cards at a time.`}});
  }
  const titles: string[] = [];
  for (const item of raw) {
    const t = textField(item, 1, 200);
    if (!t.ok) return invalid(c, {title: t.error});
    titles.push(t.value);
  }
  return {titles};
});

/** `PUT /boards/:id/watch`: exactly `{watching: boolean}`. */
const watchBody = validator('json', (value, c) => {
  const v = objectOf(value);
  if (typeof v?.watching !== 'boolean') return invalid(c, {watching: {code: 'invalid', message: 'Use true or false.'}});
  return {watching: v.watching};
});

const cardPatchBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const errors: Record<string, FieldError> = {};
  const out: {title?: string; priority?: string; dueDate?: Date | null; completed?: boolean} = {};
  if (v?.title !== undefined) {
    const t = textField(v.title, 1, 200);
    if (t.ok) out.title = t.value;
    else errors.title = t.error;
  }
  if (v?.priority !== undefined) {
    if (typeof v.priority === 'string' && (PRIORITIES as readonly string[]).includes(v.priority)) out.priority = v.priority;
    else errors.priority = {code: 'invalid', message: 'Unknown priority.'};
  }
  if (v?.dueDate !== undefined) {
    const d = dateOnly(v.dueDate);
    if (d.ok) out.dueDate = d.value;
    else errors.dueDate = {code: 'invalid', message: 'Use a date like 2026-12-31.'};
  }
  if (v?.completed !== undefined) {
    if (typeof v.completed === 'boolean') out.completed = v.completed;
    else errors.completed = {code: 'invalid', message: 'Use true or false.'};
  }
  if (!Object.keys(out).length && !Object.keys(errors).length) errors.title = {code: 'required', message: 'Nothing to change.'};
  if (Object.keys(errors).length) return invalid(c, errors);
  return out;
});

/** The card core moved to services/boards.ts (item 21); re-exported for the routes that import it from here. */
export {boardCapReached, BOARDS_PER_HOUR, boardFor, bumpRev, cardFinder, cardKeyAfter, DUE_BEFORE_START, keysAtEnd, laneFor, MAX_LANES, order, recentBoards, refused, writeTx, WRITE_TX} from '../services/boards';
export type {Tx} from '../services/boards';

/* ---------------------------------------------------------------- routes */

export const boardRoutes = new Hono()
  /* -------------------------------------------------------- workspaces */
  .get('/workspaces', withViewer, requireAuth, withDb, noStore, async c => listWorkspaces(c))

  .post('/workspaces', workspaceBody, withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const {name} = c.req.valid('json');
    // Count owned live workspaces and insert under a lock on the creator's user row (MAP-17 / REQ-5).
    const workspace = await writeTx(c.var.db, async tx => {
      if (await ownedWorkspaceCapReached(tx, userId)) return null;
      const created = await tx.workspace.create({
        data: {name, slug: slugOf(name), createdBy: userId, memberCount: 1, members: {create: {userId, role: 'owner'}}},
        select: {id: true, name: true, slug: true, plan: true, memberCount: true},
      });
      return created;
    });
    if (!workspace) return c.json(problem('limit_reached', workspaceCapMessage), 409);
    return c.json({workspace: {...workspace, role: 'owner'}}, 201);
  })

  /* ------------------------------------------------------------ boards */
  .get('/workspaces/:id/boards', cursorQuery, withViewer, requireAuth, withDb, noStore, async c => listBoards(c, idOf(c.req.param('id')), idOf(c.req.valid('query').before)))

  .post('/workspaces/:id/boards', boardBody(false), withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const workspaceId = idOf(c.req.param('id'));
    if (!workspaceId) return notFound(c);
    const member = await membership(c.var.db, workspaceId, userId);
    if (!member) return notFound(c);
    if (rankOf(member.role) < 2) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    const ent = await getEntitlements(c.var.db, workspaceId);
    if (ent?.readOnly) return c.json(problem('workspace_read_only', 'This workspace is read-only until its plan limits are fixed.'), 409);
    const recent = await c.var.db.board.findMany({
      where: {workspaceId, createdBy: userId, createdAt: {gt: new Date(Date.now() - 3_600_000)}},
      select: {id: true},
      take: BOARDS_PER_HOUR,
    });
    if (recent.length >= BOARDS_PER_HOUR) {
      c.header('Retry-After', '600');
      return c.json(problem('board_rate_limited', 'You created many boards in the last hour. Try again later.'), 429);
    }
    const body = c.req.valid('json') as NewBoard;
    const keys = keysAtEnd(null, body.lanes.length);
    const board = await writeTx(c.var.db, async tx => {
      if (await boardCapReached(tx, workspaceId, userId)) return null;
      // The plan's open-board limit (Free: 10), decided under the workspace row lock.
      if (ent && (await boardLimitReached(tx, workspaceId, ent.limits.maxBoards))) return 'board_limit' as const;
      const row = await tx.board.create({
        data: {
          workspaceId,
          name: body.name,
          visibility: body.visibility,
          bgKind: body.bgKind,
          ...(body.bgColor1 ? {bgColor1: body.bgColor1} : {}),
          ...(body.bgColor2 ? {bgColor2: body.bgColor2} : {}),
          ...(body.bgAngle !== undefined ? {bgAngle: body.bgAngle} : {}),
          ...(body.bgPattern ? {bgPattern: body.bgPattern} : {}),
          rev: 1n,
          createdBy: userId,
        },
        select: boardCols,
      });
      // The creator is a board admin: without this row a member could not open their own private board.
      await tx.boardMember.create({data: {boardId: row.id, workspaceId, userId, role: 'admin'}});
      if (body.lanes.length) {
        await tx.lane.createMany({
          data: body.lanes.map((name, i) => ({boardId: row.id, workspaceId, name, position: keys[i]!, updatedRev: 1n})),
        });
      }
      await tx.activity.create({data: {workspaceId, boardId: row.id, actorId: userId, kind: 'board.created', meta: {name: body.name}}});
      return row;
    });
    if (board === 'board_limit') return c.json(problem('board_limit_reached', boardLimitMessage(ent?.limits.maxBoards ?? 0)), 409);
    if (!board) {
      c.header('Retry-After', '600');
      return c.json(problem('board_rate_limited', 'You created many boards in the last hour. Try again later.'), 429);
    }
    return c.json({board: {id: board.id, name: board.name, visibility: board.visibility}}, 201);
  })

  .get('/boards/:id', withViewer, requireAuth, withDb, noStore, async c => getBoard(c, idOf(c.req.param('id'))))

  .patch('/boards/:id', boardBody(true), withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const body = c.req.valid('json') as Partial<NewBoard> & {archived?: boolean};
    // Archiving or making private only takes access away: allowed even while the workspace is read-only.
    const keys = Object.keys(body).filter(k => k !== 'lanes');
    const onlyRevokes =
      keys.length > 0 &&
      keys.every(k => (k === 'archived' && body.archived === true) || (k === 'visibility' && body.visibility === 'private'));
    const ctx = await boardFor(c.var.db, userId, idOf(c.req.param('id')), onlyRevokes ? 'revoke' : 'admin', body.archived === false);
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    const {workspaceId} = ctx.access;
    const {archived, lanes: _ignored, ...fields} = body;
    if (fields.bgKind === 'image' && !ctx.access.bgFileId) return invalid(c, {bgKind: {code: 'invalid', message: 'Upload a photo first.'}});
    const data = {
      ...fields,
      // Leaving `public` kills the share link for good: the old token must not come alive again if the board is later set to public.
      ...(fields.visibility !== undefined && fields.visibility !== 'public' ? {shareTokenHash: null, shareExpiresAt: null} : {}),
      ...(archived === undefined ? {} : {archivedAt: archived ? new Date() : null}),
    };
    if (!Object.keys(data).length) return c.json(problem('invalid_input', 'Nothing to change.'), 422);
    // Bringing an archived board back counts against the plan's open-board limit (archived boards don't).
    const restoring = archived === false && ctx.access.archived;
    const ent = restoring ? await getEntitlements(c.var.db, workspaceId) : null;
    const rev = await writeTx(c.var.db, async tx => {
      if (ent && (await boardLimitReached(tx, workspaceId, ent.limits.maxBoards))) return 'board_limit' as const;
      const next = await bumpRev(tx, ctx.boardId, workspaceId);
      await tx.board.updateMany({where: {id: ctx.boardId, workspaceId}, data});
      // Turned private: people without a seat can never see its notifications again; drop them (the badge never scans dead rows).
      if (fields.visibility === 'private') await dropNotificationsForPrivateBoard(tx, ctx.boardId, workspaceId);
      // Archiving ends the public link for good, as revoking it does: a restore must not bring a leaked token back.
      if (archived === true) {
        await tx.$executeRaw`
          UPDATE boards SET share_token_hash = NULL, share_expires_at = NULL,
            visibility = CASE WHEN visibility = 'public' THEN 'workspace' ELSE visibility END
          WHERE id = ${ctx.boardId} AND workspace_id = ${workspaceId}`;
      }
      await tx.activity.create({
        data: {workspaceId, boardId: ctx.boardId, actorId: userId, kind: archived === undefined ? 'board.updated' : archived ? 'board.archived' : 'board.restored'},
      });
      return next;
    });
    if (rev === 'board_limit') return c.json(problem('board_limit_reached', boardLimitMessage(ent?.limits.maxBoards ?? 0)), 409);
    return c.json({ok: true, rev: String(rev)});
  })

  .put('/boards/:id/star', withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await boardFor(c.var.db, userId, idOf(c.req.param('id')), 'read');
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    // ON CONFLICT DO NOTHING: a double click (two parallel PUTs) never races into a unique-key error (API-5).
    await c.var.db.boardStar.createMany({data: [{userId, boardId: ctx.boardId}], skipDuplicates: true});
    return c.json({ok: true, starred: true});
  })

  .delete('/boards/:id/star', withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await boardFor(c.var.db, userId, idOf(c.req.param('id')), 'read');
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    await c.var.db.boardStar.deleteMany({where: {userId, boardId: ctx.boardId}});
    return c.json({ok: true, starred: false});
  })

  /* ---- board watch: this person's own flag, so reading the board is enough (viewers too); the rev is untouched ---- */
  .put('/boards/:id/watch', watchBody, withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const {watching} = c.req.valid('json');
    // The demo check and the board access in parallel (one round trip); the demo admin is refused first (D11).
    const [demo, ctx] = await Promise.all([isDemoViewer(c), boardFor(c.var.db, userId, idOf(c.req.param('id')), 'read', true)]);
    if (demo) return refuseDemo(c);
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    const {workspaceId} = ctx.access;
    // Idempotent both ways: ON CONFLICT DO NOTHING on (board_id, user_id), and a delete of nothing is fine.
    if (watching) await c.var.db.boardWatcher.createMany({data: [{boardId: ctx.boardId, userId, workspaceId}], skipDuplicates: true});
    else await c.var.db.boardWatcher.deleteMany({where: {boardId: ctx.boardId, userId, workspaceId}});
    return c.json({watching});
  })

  /* -------------------------------------------------------------- sync */
  .get('/boards/:id/rev', withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const boardId = idOf(c.req.param('id'));
    if (!boardId) return notFound(c, 'board');
    // ONE query: access (membership, private-board seat) and the revision together.
    const access = await boardAccess(c.var.db, boardId, userId);
    if (!access) return notFound(c, 'board');
    return c.json({rev: String(access.rev), archived: access.archived});
  })

  .get('/boards/:id/changes', cursorQuery, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const ctx = await boardFor(db, c.var.viewer.id!, idOf(c.req.param('id')), 'read');
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    const {workspaceId} = ctx.access;
    const raw = c.req.valid('query').since;
    if (!/^\d{1,15}$/.test(raw)) return invalid(c, {since: {code: 'invalid', message: 'Send the revision you have.'}});
    const since = BigInt(raw);
    // The revision is read FIRST and the lanes/cards are bounded by it (updatedRev <= rev): the three reads run in
    // separate snapshots, so a write that lands in between (rev bump + row change commit together) is either
    // inside this delta or has updatedRev > rev and comes with the next one; it can never be skipped.
    // Revision, name and background come from the access read (one query, already the first read).
    const board = ctx.access;
    const head = {
      rev: String(board.rev),
      archived: board.archived,
      board: {
        name: board.name,
        visibility: board.visibility,
        bgKind: board.bgKind,
        bgColor1: board.bgColor1,
        bgColor2: board.bgColor2,
        bgAngle: board.bgAngle,
        bgPattern: board.bgPattern,
        bgImage: bgImageUrl(ctx.boardId, board.bgFileId),
        cardNumbers: board.cardNumbers,
        cardAging: board.cardAging,
        voting: board.voting,
        role: ctx.access.boardRole,
        canWrite: ctx.access.canWrite,
        canAdmin: ctx.access.canAdmin,
      },
    };
    // The poll asks here directly: nothing changed since the client's revision (the common case) is the access read
    // alone, no lane, card or card-face query. A `since` AHEAD of the board (a stale reload racing a poll) is answered
    // the same way; the client ignores an answer older than what it holds.
    if (since >= board.rev) return c.json({...head, truncated: false, lanes: [], cards: [], removed: []});
    const upto = {gt: since, lte: board.rev};
    const [lanes, changed, parents, exits, mirrorList] = await Promise.all([
      db.lane.findMany({where: {workspaceId, boardId: ctx.boardId, updatedRev: upto}, orderBy: {updatedRev: 'asc'}, take: CHANGES_CAP + 1, select: laneCols}),
      db.card.findMany({where: {workspaceId, boardId: ctx.boardId, updatedRev: upto}, orderBy: {updatedRev: 'asc'}, take: CHANGES_CAP + 1, select: cardCols}),
      // Sub-cards (docs/product/features/sub-cards.md): the parents, on this board, of the cards changed here, so their
      // progress (read with the faces below) follows a sub-card changed by any write path. Same round trip.
      parentsOfChanged(db, workspaceId, ctx.boardId, since, board.rev, CHANGES_CAP + 1),
      // Cards that left this board for another one (their rows now carry the other board's id, so the read above
      // cannot see them): the client drops them. The (board_id, rev) index serves it.
      db.cardBoardExit.findMany({where: {boardId: ctx.boardId, workspaceId, rev: upto}, orderBy: {rev: 'asc'}, take: CHANGES_CAP + 1, select: {cardId: true}}),
      // Every change on this board also sends its mirrors again, in full (at most MIRRORS_PER_BOARD), so their source
      // cards' faces are as fresh as the board (docs/product/features/card-links.md).
      mirrorRows(db, workspaceId, ctx.boardId, c.var.viewer.id!),
    ]);
    const seen = new Set(changed.map(card => card.id));
    const cards = [...changed, ...parents.filter(card => !seen.has(card.id))];
    // Too many changes for a delta: the client reloads the board instead. Only the changed cards count toward the cap
    // (the parents ride along, bounded by the same cap in their own read).
    const truncated = lanes.length > CHANGES_CAP || changed.length > CHANGES_CAP || exits.length > CHANGES_CAP;
    // A card that left and came back within the range is in `cards` (it is here now): never also removed.
    const here = new Set(cards.map(card => card.id));
    const removed = [...new Set(exits.map(e => e.cardId))].filter(id => !here.has(id));
    if (truncated) return c.json({...head, truncated, lanes: [], cards: [], removed: []});
    const shaped = cards.map(cardShape);
    const extras = await faceExtras(db, workspaceId, [...shaped.map(card => card.id), ...mirrorSourceIds(mirrorList)], board.voting ? c.var.viewer.id! : null);
    return c.json({
      ...head,
      truncated,
      lanes: lanes.map(laneShape),
      cards: foldFaces(shaped, extras),
      removed,
      mirrors: mirrorsOut(mirrorList, extras),
    });
  })

  /* ------------------------------------------------------------- lanes */
  .post('/boards/:id/lanes', laneBody(false), withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await boardFor(c.var.db, userId, idOf(c.req.param('id')), 'write');
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    const {workspaceId} = ctx.access;
    const input = c.req.valid('json');
    const result = await writeTx(c.var.db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, workspaceId);
      // Count and last key are read AFTER the board lock: two parallel adds cannot share a key or pass the cap together.
      const [count, last] = await Promise.all([
        tx.lane.count({where: {workspaceId, boardId: ctx.boardId, archivedAt: null}}),
        laneFinder(tx, workspaceId, ctx.boardId)({}, 'desc'),
      ]);
      if (count >= MAX_LANES) return 'limit' as const;
      const lane = await tx.lane.create({
        data: {
          boardId: ctx.boardId,
          workspaceId,
          name: input.name!,
          position: generateKeyBetween(last?.position ?? null, null),
          colorHex: input.colorHex ?? null,
          wipLimit: input.wipLimit ?? null,
          updatedRev: rev,
        },
        select: laneCols,
      });
      await tx.activity.create({data: {workspaceId, boardId: ctx.boardId, actorId: userId, kind: 'lane.created', meta: {name: lane.name}}});
      return {lane, rev};
    });
    if (result === 'limit') return c.json(problem('limit_reached', `A board holds up to ${MAX_LANES} lists.`), 409);
    return c.json({lane: {...laneShape(result.lane), cards: [], loaded: true, hasMore: false}, rev: String(result.rev)}, 201);
  })

  .patch('/lanes/:id', laneBody(true), withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await laneFor(c.var.db, userId, idOf(c.req.param('id')), 'write');
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    const input = c.req.valid('json');
    if (!Object.keys(input).length) return c.json(problem('invalid_input', 'Nothing to change.'), 422);
    const {workspaceId} = ctx.access;
    const out = await writeTx(c.var.db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, workspaceId);
      const {count} = await tx.lane.updateMany({
        where: {id: ctx.lane.id, boardId: ctx.boardId, workspaceId, archivedAt: null},
        data: {...input, updatedRev: rev},
      });
      if (!count) return null;
      if (input.name !== undefined) {
        await tx.activity.create({data: {workspaceId, boardId: ctx.boardId, actorId: userId, kind: 'lane.updated', meta: {laneId: ctx.lane.id}}});
      }
      return rev;
    });
    return out === null ? notFound(c, 'lane') : c.json({ok: true, rev: String(out)});
  })

  .post('/lanes/:id/move', moveBody(false), withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await laneFor(c.var.db, userId, idOf(c.req.param('id')), 'write');
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    const {workspaceId} = ctx.access;
    const {afterId} = c.req.valid('json');
    // No pre-check outside the transaction (it cost 2-3 round trips and is recomputed under the lock anyway): a stale
    // move throws StaleMove inside it, which rolls the rev bump back, as the card move does.
    const out = await writeTx(c.var.db, async tx => {
        const rev = await bumpRev(tx, ctx.boardId, workspaceId);
        // Recomputed under the board lock (bumpRev took it): the siblings are exactly as they are now.
        let key = await keyAfter(laneFinder(tx, workspaceId, ctx.boardId), afterId, ctx.lane.id, 'signal');
        if (key === 'exhausted') {
          await rebalance(tx, 'lanes', ctx.boardId, ctx.boardId, workspaceId, ctx.lane.id, rev);
          key = await keyAfter(laneFinder(tx, workspaceId, ctx.boardId), afterId, ctx.lane.id);
        }
        if (key === 'stale' || key === 'exhausted') throw new StaleMove();
        await tx.lane.updateMany({where: {id: ctx.lane.id, boardId: ctx.boardId, workspaceId}, data: {position: key, updatedRev: rev}});
        await tx.activity.create({data: {workspaceId, boardId: ctx.boardId, actorId: userId, kind: 'lane.moved', meta: {laneId: ctx.lane.id}}});
        return {rev, key};
      })
      .catch(err => {
        if (err instanceof StaleMove) return null;
        throw err;
      });
    if (!out) return stale(c);
    return c.json({ok: true, rev: String(out.rev), position: out.key});
  })

  .post('/lanes/:id/archive', withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await laneFor(c.var.db, userId, idOf(c.req.param('id')), 'write');
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    const {workspaceId} = ctx.access;
    const rev = await writeTx(c.var.db, async tx => {
      const next = await bumpRev(tx, ctx.boardId, workspaceId);
      await tx.lane.updateMany({where: {id: ctx.lane.id, boardId: ctx.boardId, workspaceId}, data: {archivedAt: new Date(), updatedRev: next}});
      await tx.activity.create({data: {workspaceId, boardId: ctx.boardId, actorId: userId, kind: 'lane.archived', meta: {laneId: ctx.lane.id}}});
      return next;
    });
    return c.json({ok: true, rev: String(rev)});
  })

  /* ------------------------------------------------------------- cards */
  .get('/lanes/:id/cards', cursorQuery, withViewer, requireAuth, withDb, noStore, async c => laneCards(c, idOf(c.req.param('id')), c.req.valid('query').after))

  .post('/lanes/:id/cards', newCardsBody, withViewer, requireAuth, withDb, noStore, async c => createCards(c, idOf(c.req.param('id')), c.req.valid('json')))

  .patch('/cards/:id', cardPatchBody, withViewer, requireAuth, withDb, noStore, async c => patchCard(c, idOf(c.req.param('id')), c.req.valid('json')))

  .post('/cards/:id/move', moveBody(true), withViewer, requireAuth, withDb, noStore, async c => moveCard(c, idOf(c.req.param('id')), c.req.valid('json')))

  .post('/cards/:id/archive', withViewer, requireAuth, withDb, noStore, async c => archiveCard(c, idOf(c.req.param('id')), true))
  .post('/cards/:id/restore', withViewer, requireAuth, withDb, noStore, async c => archiveCard(c, idOf(c.req.param('id')), false));
