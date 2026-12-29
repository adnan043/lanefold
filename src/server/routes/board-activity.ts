import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {requireAuth, withDb, withViewer} from '../../platform/guards';
import {BOARD_ACTIVITY_PAGE, type BoardActivityRow, shapeBoardActivity} from '../board-activity';
import {idOf} from '../validation';
import {noStore} from './card-detail';
import {boardFor, refused} from './boards';

/**
 * The board activity feed (docs/product/features/board-activity.md, roadmap item 3):
 *
 *   GET /boards/:id/activity?before=<id>   newest first, 30 a page; `next` is the `before` of the next page
 *
 * Rules (server side):
 *  - READ access to the board (boardFor 'read': another workspace, a private board without a seat, somebody else's
 *    Inbox, a board of an archived workspace are all 404). Signed in only: a public share link never reaches this.
 *  - The workspace and the board are in the where; the index activity (workspace_id, board_id, id DESC) serves it.
 *  - Every name comes from THIS board: each join to a card, list, label or field also matches its board_id, so nothing
 *    of another board (a private one included) leaks through a card that moved. People: names only, never an email.
 *  - ONE statement for the page (plus boardFor): no query per row. Not cached: who may read it is checked each time and
 *    a new row must show at once.
 */

const pageQuery = validator('query', value => ({before: typeof value.before === 'string' ? value.before : ''}));

export const boardActivityRoutes = new Hono().get('/boards/:id/activity', pageQuery, withViewer, requireAuth, withDb, noStore, async c => {
  const db = c.var.db;
  const ctx = await boardFor(db, c.var.viewer.id!, idOf(c.req.param('id')), 'read', true);
  if (refused(ctx)) return c.json(ctx.body, ctx.status);
  const {boardId} = ctx;
  const {workspaceId} = ctx.access;
  const raw = c.req.valid('query').before;
  const before = /^\d{1,18}$/.test(raw) ? BigInt(raw) : null;

  const rows = await db.$queryRaw<BoardActivityRow[]>`
    SELECT a.id, a.kind, a.created_at,
      u.name AS actor_name,
      a.meta->>'flowName' AS flow_name,
      c.id AS card_id, c.title AS card_title,
      lf.name AS from_name, lt.name AS to_name, ln.name AS list_name,
      lb.name AS label_name, cf.name AS field_name, pu.name AS person_name,
      a.meta->>'name' AS meta_name, a.meta->>'count' AS meta_count, a.meta->>'action' AS bulk_action,
      a.meta->>'fromBoard' AS from_board, a.meta->>'toBoard' AS to_board
    FROM activity a
    LEFT JOIN users u ON u.id = a.actor_id
    LEFT JOIN cards c ON c.id = a.card_id AND c.board_id = ${boardId}::int AND c.workspace_id = ${workspaceId}::int
    LEFT JOIN lanes lf ON lf.id = CASE WHEN (a.meta->>'from') ~ '^[0-9]{1,9}$' THEN (a.meta->>'from')::int END
      AND lf.board_id = ${boardId}::int AND lf.workspace_id = ${workspaceId}::int
    LEFT JOIN lanes lt ON lt.id = CASE WHEN (a.meta->>'to') ~ '^[0-9]{1,9}$' THEN (a.meta->>'to')::int END
      AND lt.board_id = ${boardId}::int AND lt.workspace_id = ${workspaceId}::int
    LEFT JOIN lanes ln ON ln.id = CASE WHEN (a.meta->>'laneId') ~ '^[0-9]{1,9}$' THEN (a.meta->>'laneId')::int END
      AND ln.board_id = ${boardId}::int AND ln.workspace_id = ${workspaceId}::int
    LEFT JOIN labels lb ON lb.id = CASE WHEN (a.meta->>'labelId') ~ '^[0-9]{1,9}$' THEN (a.meta->>'labelId')::int END
      AND lb.board_id = ${boardId}::int AND lb.workspace_id = ${workspaceId}::int
    LEFT JOIN custom_fields cf ON cf.id = CASE WHEN (a.meta->>'fieldId') ~ '^[0-9]{1,9}$' THEN (a.meta->>'fieldId')::int END
      AND cf.board_id = ${boardId}::int AND cf.workspace_id = ${workspaceId}::int
    LEFT JOIN users pu ON a.kind LIKE 'board.member%'
      AND pu.id = CASE WHEN (a.meta->>'userId') ~ '^[0-9]{1,9}$' THEN (a.meta->>'userId')::int END
    WHERE a.workspace_id = ${workspaceId}::int AND a.board_id = ${boardId}::int
      AND (${before}::bigint IS NULL OR a.id < ${before}::bigint)
      -- A per-card row of a bulk or list action (partOf): the action's own row already says it once.
      AND (a.meta->>'partOf') IS NULL
    ORDER BY a.id DESC
    LIMIT ${BOARD_ACTIVITY_PAGE + 1}`;

  const page = rows.slice(0, BOARD_ACTIVITY_PAGE);
  return c.json({
    items: page.map(r => shapeBoardActivity(r, boardId)),
    next: rows.length > BOARD_ACTIVITY_PAGE ? String(page[page.length - 1]!.id) : null,
  });
});
