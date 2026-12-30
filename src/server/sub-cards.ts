import {Prisma, type PrismaClient} from '../generated/prisma/client';
import {textField, type FieldError} from './validation';

/**
 * Sub-cards (docs/product/features/sub-cards.md, roadmap item 10): the rules and the SQL the routes
 * (routes/sub-cards.ts), the card face read (card-faces.ts) and the cross-board move (routes/card-move-board.ts) share.
 * A sub-card is a card whose `parent_card_id` names a card of the SAME board; one level only. Every read here only
 * counts or shows a link whose two cards are on the same board and in the same workspace, so a write path that forgets
 * to unlink can never leak a card or miscount. Values only ever travel as parameters of the tagged `Prisma.sql`.
 */

/** Sub-cards one parent may hold (archived ones count: they are still linked). The panel lists them all. */
export const SUB_CARDS_PER_PARENT = 50;
const TITLE_MAX = 200;
const MAX_ID = 2_147_483_647;

type Tx = Pick<PrismaClient, '$queryRaw' | '$executeRaw'>;
type Parsed<T> = {ok: true; value: T} | {ok: false; errors: Record<string, FieldError>};

/** `POST /cards/:id/sub-cards`: exactly one of a new card's `title` and an existing card's `cardId`. */
export function parseSubCardBody(v: Record<string, unknown>): Parsed<{title: string} | {cardId: number}> {
  const hasTitle = v.title !== undefined;
  const hasCard = v.cardId !== undefined;
  if (hasTitle === hasCard) return {ok: false, errors: {title: {code: 'required', message: 'Enter a title or choose a card.'}}};
  if (hasTitle) {
    const t = textField(v.title, 1, TITLE_MAX);
    return t.ok ? {ok: true, value: {title: t.value}} : {ok: false, errors: {title: t.error}};
  }
  const id = v.cardId;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || id > MAX_ID) return {ok: false, errors: {cardId: {code: 'required', message: 'Choose a card.'}}};
  return {ok: true, value: {cardId: id}};
}

/** A checklist item's text as a card title: trimmed and cut to the card's 200 characters. */
export function subCardTitle(text: string): string {
  const t = text.trim().slice(0, TITLE_MAX).trim();
  return t || 'Untitled';
}

export type LinkRefusal = 'self' | 'not_on_board' | 'is_sub_card' | 'has_sub_cards' | 'has_parent' | 'sub_card_limit';

/**
 * May this card (`child`, null for a card about to be made) become a sub-card of `parentId`? Read UNDER the board lock
 * (routes/sub-cards.ts), so the answer still holds at the insert. `onBoard`: an open card of the parent's board and
 * workspace (false for a missing card, another board or another workspace alike: one answer, no oracle). An archived
 * card of the board is allowed (Undo of removing an archived sub-card puts it back); `archived` is informational.
 */
export function linkRefusal(s: {
  parentId: number;
  parentParentId: number | null;
  parentSubCount: number;
  child: {id: number; onBoard: boolean; archived: boolean; parentId: number | null; subCount: number} | null;
}): LinkRefusal | null {
  const c = s.child;
  if (c && c.id === s.parentId) return 'self';
  // An archived card of the board may be linked (Undo of removing an archived sub-card); it is not counted while archived.
  if (c && !c.onBoard) return 'not_on_board';
  if (s.parentParentId !== null) return 'is_sub_card';
  if (c && c.parentId !== null) return 'has_parent';
  if (c && c.subCount > 0) return 'has_sub_cards';
  if (s.parentSubCount >= SUB_CARDS_PER_PARENT) return 'sub_card_limit';
  return null;
}

/** The answer for each refusal: status, error code, words (and the field for a 422). */
export const REFUSALS: Record<LinkRefusal, {status: 409 | 422; code: string; words: string; field?: string}> = {
  self: {status: 422, code: 'invalid', words: 'A card cannot be its own sub-card.', field: 'cardId'},
  not_on_board: {status: 422, code: 'not_on_board', words: 'Choose a card of this board.', field: 'cardId'},
  is_sub_card: {status: 409, code: 'is_sub_card', words: 'A sub-card cannot have sub-cards of its own.'},
  has_parent: {status: 409, code: 'has_parent', words: 'That card is already a sub-card. Remove it from its parent first.'},
  has_sub_cards: {status: 409, code: 'has_sub_cards', words: 'A card with sub-cards cannot become a sub-card.'},
  sub_card_limit: {status: 409, code: 'sub_card_limit', words: `A card can have at most ${SUB_CARDS_PER_PARENT} sub-cards.`},
};

/**
 * The parent's state and the picked card's, read in ONE statement under the board lock: the parent's list while it is
 * still an open card of the board, its own parent (only
 * one on the same board counts), how many sub-cards it holds (bounded), and for `childId` whether it is a card of this
 * board and workspace, archived, its parent and its own sub-card count.
 */
export async function linkState(tx: Tx, workspaceId: number, boardId: number, parentId: number, childId: number | null) {
  const [row] = await tx.$queryRaw<
    {p_lane: number | null; p_parent: number | null; p_subs: bigint; c_id: number | null; c_archived: boolean | null; c_parent: number | null; c_subs: bigint}[]
  >`
    SELECT
      (SELECT p.lane_id FROM cards p WHERE p.id = ${parentId}::int AND p.board_id = ${boardId}::int AND p.workspace_id = ${workspaceId}::int
        AND p.archived_at IS NULL) AS p_lane,
      (SELECT pp.id FROM cards p JOIN cards pp ON pp.id = p.parent_card_id AND pp.board_id = p.board_id AND pp.workspace_id = p.workspace_id
        WHERE p.id = ${parentId}::int AND p.board_id = ${boardId}::int AND p.workspace_id = ${workspaceId}::int) AS p_parent,
      (SELECT count(*) FROM (SELECT 1 FROM cards s WHERE s.parent_card_id = ${parentId}::int AND s.board_id = ${boardId}::int
        AND s.workspace_id = ${workspaceId}::int LIMIT ${SUB_CARDS_PER_PARENT}) x) AS p_subs,
      c.id AS c_id, (c.archived_at IS NOT NULL) AS c_archived, cp.id AS c_parent,
      (SELECT count(*) FROM (SELECT 1 FROM cards k WHERE k.parent_card_id = ${childId ?? 0}::int AND k.board_id = ${boardId}::int
        AND k.workspace_id = ${workspaceId}::int LIMIT 1) y) AS c_subs
    FROM (SELECT 1) one
    LEFT JOIN cards c ON c.id = ${childId ?? 0}::int AND c.board_id = ${boardId}::int AND c.workspace_id = ${workspaceId}::int
    LEFT JOIN cards cp ON cp.id = c.parent_card_id AND cp.board_id = c.board_id AND cp.workspace_id = c.workspace_id`;
  return {
    /** The parent's list, or null when it is no longer an open card of this board (archived or moved meanwhile). */
    parentLaneId: row?.p_lane ?? null,
    parentParentId: row?.p_parent ?? null,
    parentSubCount: Number(row?.p_subs ?? 0),
    child:
      childId === null
        ? null
        : {id: childId, onBoard: row?.c_id != null, archived: row?.c_archived === true, parentId: row?.c_parent ?? null, subCount: Number(row?.c_subs ?? 0)},
  };
}

/* --------------------------------------------------------------- reads */

/** One sub-card in the panel. */
export type SubCardOut = {id: number; number: number | null; title: string; laneId: number; laneName: string; completed: boolean; archived: boolean};
/** The parent as a sub-card's panel shows it. */
export type ParentOut = {id: number; number: number | null; title: string; completed: boolean; archived: boolean};

/**
 * The panel's read for card `cardId` on board `boardId` (the caller proved the viewer may read it): its parent (only on
 * the same board) and its sub-cards (same board and workspace, list order then position, at most the cap), in ONE
 * statement. Numbers only while the board shows them.
 */
export async function subCardsOf(db: PrismaClient, workspaceId: number, boardId: number, cardId: number): Promise<{parent: ParentOut | null; subCards: SubCardOut[]}> {
  const rows = await db.$queryRaw<
    {kind: 'parent' | 'sub'; id: number; number: number | null; title: string; lane_id: number; lane_name: string; completed: boolean; archived: boolean}[]
  >`
    SELECT * FROM (
      (SELECT 'parent' AS kind, p.id, CASE WHEN b.card_numbers THEN p.number END AS number, p.title, p.lane_id, l.name AS lane_name,
              (p.completed_at IS NOT NULL) AS completed, (p.archived_at IS NOT NULL) AS archived, ''::text AS lp, ''::text AS cp
       FROM cards c
       JOIN cards p ON p.id = c.parent_card_id AND p.board_id = c.board_id AND p.workspace_id = c.workspace_id
       JOIN lanes l ON l.id = p.lane_id
       JOIN boards b ON b.id = p.board_id
       WHERE c.id = ${cardId}::int AND c.board_id = ${boardId}::int AND c.workspace_id = ${workspaceId}::int)
      UNION ALL
      (SELECT 'sub' AS kind, s.id, CASE WHEN b.card_numbers THEN s.number END, s.title, s.lane_id, l.name,
              (s.completed_at IS NOT NULL), (s.archived_at IS NOT NULL), l.position::text, s.position::text
       FROM cards s
       JOIN lanes l ON l.id = s.lane_id
       JOIN boards b ON b.id = s.board_id
       WHERE s.parent_card_id = ${cardId}::int AND s.board_id = ${boardId}::int AND s.workspace_id = ${workspaceId}::int
       ORDER BY l.position COLLATE "C", l.id, s.position COLLATE "C", s.id
       LIMIT ${SUB_CARDS_PER_PARENT})
    ) t
    ORDER BY t.kind = 'sub', t.lp COLLATE "C", t.lane_id, t.cp COLLATE "C", t.id`;
  const parentRow = rows.find(r => r.kind === 'parent');
  return {
    parent: parentRow ? {id: parentRow.id, number: parentRow.number, title: parentRow.title, completed: parentRow.completed, archived: parentRow.archived} : null,
    subCards: rows
      .filter(r => r.kind === 'sub')
      .map(r => ({id: r.id, number: r.number, title: r.title, laneId: r.lane_id, laneName: r.lane_name, completed: r.completed, archived: r.archived})),
  };
}

/** What a card face carries for sub-cards. `parentId` only for a parent on the same board. */
export type SubCardFace = {parentId: number | null; subTotal: number; subDone: number};

/**
 * The card face's sub-card part for a page of cards (card-faces.ts runs it beside the labels, members and covers: no
 * extra round trip): each card's parent on the same board, and done / total over its open sub-cards on the same board.
 * Only cards that have either come back. Each card is a primary-key read plus a probe of the partial parent index.
 */
export function subCardFaceRows(db: PrismaClient, workspaceId: number, list: Prisma.Sql) {
  return db.$queryRaw<{card_id: number; parent_id: number | null; total: number; done: number}[]>`
    SELECT c.id AS card_id, p.id AS parent_id, s.total, s.done
    FROM cards c
    LEFT JOIN cards p ON p.id = c.parent_card_id AND p.board_id = c.board_id AND p.workspace_id = c.workspace_id
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS total, (count(*) FILTER (WHERE k.completed_at IS NOT NULL))::int AS done
      FROM cards k
      WHERE k.parent_card_id = c.id AND k.board_id = c.board_id AND k.workspace_id = c.workspace_id AND k.archived_at IS NULL
    ) s
    WHERE c.id IN (${list}) AND c.workspace_id = ${workspaceId} AND (p.id IS NOT NULL OR s.total > 0)`;
}

/**
 * The changes delta's part (boards.ts `GET /boards/:id/changes`): the parents, on board `boardId`, of the cards whose
 * `updated_rev` is in (since, upto], so a parent's progress follows a sub-card changed by ANY write path without that
 * path stamping the parent. The changed cards come off the (board_id, updated_rev) index first, bounded to the same cap
 * as the delta's own card read (beyond it the delta is truncated anyway), then their parents by primary key: never a
 * walk of the board. Same columns and names as the delta's own card read.
 */
export async function parentsOfChanged(db: PrismaClient, workspaceId: number, boardId: number, since: bigint, upto: bigint, cap: number) {
  const rows = await db.$queryRaw<
    {id: number; number: number | null; lane_id: number; title: string; position: string; priority: string; start_date: Date | null; due_date: Date | null; due_at: Date | null; created_at: Date; completed_at: Date | null;
     checklist_total: number; checklist_done: number; comment_count: number; attachment_count: number; archived_at: Date | null; updated_rev: bigint;
     cover_color: string | null; cover_full: boolean; lane_entered_at: Date; vote_count: number}[]
  >`
    SELECT p.id, p.number, p.lane_id, p.title, p.position, p.priority, p.start_date, p.due_date, p.due_at, p.created_at, p.completed_at,
           p.checklist_total, p.checklist_done, p.comment_count, p.attachment_count, p.archived_at, p.updated_rev, p.cover_color, p.cover_full,
           p.lane_entered_at, p.vote_count
    FROM cards p
    WHERE p.workspace_id = ${workspaceId}::int AND p.board_id = ${boardId}::int AND p.id IN (
      SELECT k.parent_card_id FROM (
        SELECT parent_card_id FROM cards
        WHERE workspace_id = ${workspaceId}::int AND board_id = ${boardId}::int AND updated_rev > ${since}::bigint AND updated_rev <= ${upto}::bigint
        ORDER BY updated_rev
        LIMIT ${cap}::int
      ) k
      WHERE k.parent_card_id IS NOT NULL)`;
  return rows.map(r => ({
    id: r.id, number: r.number, laneId: r.lane_id, title: r.title, position: r.position, priority: r.priority, startDate: r.start_date, dueDate: r.due_date, dueAt: r.due_at,
    createdAt: r.created_at, completedAt: r.completed_at, checklistTotal: r.checklist_total, checklistDone: r.checklist_done, commentCount: r.comment_count,
    attachmentCount: r.attachment_count, archivedAt: r.archived_at, updatedRev: r.updated_rev, coverColor: r.cover_color, coverFull: r.cover_full,
    laneEnteredAt: r.lane_entered_at, voteCount: r.vote_count,
  }));
}

/* -------------------------------------------------------------- unlink */

/**
 * Card `cardId` is leaving board `fromBoardId` (a move to another board): it stops being a sub-card, and its own
 * sub-cards (which stay on the old board) stop being its sub-cards. ONE statement, inside the move's transaction AFTER
 * it bumped the old board (`rev` is that board's new rev): the old parent and the freed sub-cards are stamped with it,
 * so open copies of the old board see the parent's progress drop and the sub-cards lose their mark; activity on every
 * card that changed (`reason: 'moved_board'`). Any path that moves a card across boards must call it (a Flow action
 * "move to another board" included). Returns how many links it removed.
 */
export async function unlinkSubCardsOnBoardChange(
  tx: Tx,
  a: {workspaceId: number; cardId: number; fromBoardId: number; rev: bigint; actorId: number | null}
): Promise<number> {
  const {workspaceId, cardId, fromBoardId, rev, actorId} = a;
  const meta = (key: 'subCardId' | 'parentId', id: Prisma.Sql) => Prisma.sql`jsonb_build_object(${key}::text, ${id}, 'reason', 'moved_board')`;
  const [row] = await tx.$queryRaw<{n: number}[]>`
    WITH me AS (
      SELECT c.parent_card_id AS parent_id FROM cards c WHERE c.id = ${cardId}::int AND c.workspace_id = ${workspaceId}::int
    ), up AS (
      UPDATE cards SET parent_card_id = NULL
      WHERE id = ${cardId}::int AND workspace_id = ${workspaceId}::int AND parent_card_id IS NOT NULL
      RETURNING id
    ), par AS (
      UPDATE cards SET updated_rev = ${rev}::bigint
      WHERE id = (SELECT parent_id FROM me) AND board_id = ${fromBoardId}::int AND workspace_id = ${workspaceId}::int
        AND EXISTS (SELECT 1 FROM up)
      RETURNING id
    ), kids AS (
      UPDATE cards SET parent_card_id = NULL, updated_rev = ${rev}::bigint
      WHERE parent_card_id = ${cardId}::int AND board_id = ${fromBoardId}::int AND workspace_id = ${workspaceId}::int
      RETURNING id
    ), act AS (
      INSERT INTO activity (workspace_id, board_id, card_id, actor_id, kind, meta)
      SELECT ${workspaceId}::int, ${fromBoardId}::int, x.card_id, ${actorId}::int, x.kind, x.meta
      FROM (
        SELECT par.id AS card_id, 'card.subcard_removed' AS kind, ${meta('subCardId', Prisma.sql`${cardId}::int`)} AS meta FROM par
        UNION ALL
        SELECT ${cardId}::int, 'card.subcard_parent_unset', ${meta('parentId', Prisma.sql`(SELECT parent_id FROM me)`)} FROM up
        UNION ALL
        SELECT kids.id, 'card.subcard_parent_unset', ${meta('parentId', Prisma.sql`${cardId}::int`)} FROM kids
        UNION ALL
        SELECT ${cardId}::int, 'card.subcard_removed', ${meta('subCardId', Prisma.sql`kids.id`)} FROM kids
      ) x
    )
    SELECT ((SELECT count(*) FROM up) + (SELECT count(*) FROM kids))::int AS n`;
  return row?.n ?? 0;
}
