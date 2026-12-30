import {Prisma, type PrismaClient} from '../generated/prisma/client';
import {faceExtras, type FaceExtras} from './card-faces';

/**
 * Card links and mirror cards (docs/product/features/card-links.md, roadmap item 9): the SQL both the routes
 * (routes/card-links.ts) and the board read (routes/boards.ts) share. Values only ever travel as parameters of the
 * tagged `Prisma.sql`; the table aliases are fixed in this file.
 */

/** Links one card may have (both directions together). */
export const LINKS_PER_CARD = 50;
/** Mirrors one board may show. The board read returns them all, so the cap keeps that answer small. */
export const MIRRORS_PER_BOARD = 100;
/** Boards one card may be mirrored on (the panel's "Mirrored on" list shows them all). */
export const MIRRORS_PER_CARD = 20;

/** What a person picks in the panel, from the card they are on: it relates to, duplicates, or is duplicated by the other. */
export const LINK_KINDS = ['relates', 'duplicates', 'duplicated_by'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/**
 * The stored row for a link picked on card `from` to card `to`. `relates` is symmetric: lower id first, so a pair is one
 * row. `duplicates`: `card_id` duplicates `linked_card_id` ("Duplicated by" is the same row read from the other card).
 * The table's pair key (LEAST, GREATEST) refuses a second link of the same two cards whatever its kind.
 */
export function storedLink(from: number, to: number, kind: LinkKind): {cardId: number; linkedCardId: number; kind: 'relates' | 'duplicates'} {
  if (kind === 'relates') return {cardId: Math.min(from, to), linkedCardId: Math.max(from, to), kind: 'relates'};
  if (kind === 'duplicates') return {cardId: from, linkedCardId: to, kind: 'duplicates'};
  return {cardId: to, linkedCardId: from, kind: 'duplicates'};
}

/** A stored row as seen from card `viewedFrom`: the kind the panel shows there. */
export function kindFrom(viewedFrom: number, row: {cardId: number; kind: string}): LinkKind {
  if (row.kind !== 'duplicates') return 'relates';
  return row.cardId === viewedFrom ? 'duplicates' : 'duplicated_by';
}

/**
 * True for a board `sb` the user may open: the SAME rules as `boardReadable` / `resolveAccess` (board-access-via.ts),
 * spelled in SQL on the alias `sb` so one statement can hide what each row's board does not let them read:
 *   a live workspace; never another person's Inbox; then a seat (a guest's, or a member's override) not on an Inbox
 *   they are not a member for; their own Inbox as a member; a workspace member on a board that is not private; or a
 *   workspace owner or admin. tests/integration/readable-board-sql.test.ts runs it, `resolveAccess` and `boardReadable`
 *   on the same rows in Postgres, over every workspace role, seat, visibility, Inbox and archived workspace.
 */
export function readableBoardSql(userId: number): Prisma.Sql {
  const member = Prisma.sql`EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = sb.workspace_id AND wm.user_id = ${userId}
    AND wm.role IN ('viewer', 'member', 'admin', 'owner'))`;
  return Prisma.sql`(
    (sb.inbox_of IS NULL OR sb.inbox_of = ${userId})
    AND EXISTS (SELECT 1 FROM workspaces sw WHERE sw.id = sb.workspace_id AND sw.archived_at IS NULL)
    AND (
      (EXISTS (SELECT 1 FROM board_members sbm WHERE sbm.board_id = sb.id AND sbm.user_id = ${userId} AND sbm.role IN ('admin', 'member', 'viewer'))
        AND (sb.inbox_of IS NULL OR ${member}))
      OR (sb.inbox_of = ${userId} AND ${member})
      OR (sb.visibility <> 'private' AND ${member})
      OR EXISTS (SELECT 1 FROM workspace_members wa WHERE wa.workspace_id = sb.workspace_id AND wa.user_id = ${userId} AND wa.role IN ('owner', 'admin'))
    ))`;
}

const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/* ------------------------------------------------------------------ links */

type LinkRow = {
  id: number;
  card_id: number;
  kind: string;
  other_id: number | null;
  number: number | null;
  title: string | null;
  board_id: number | null;
  board_name: string | null;
  lane_name: string | null;
  completed: boolean | null;
  archived: boolean | null;
};

/** One link in the panel. `card` null: a card the viewer can't open (no title, number or board name ever leaves). */
export type LinkOut = {
  id: number;
  kind: LinkKind;
  card: {id: number; number: number | null; title: string; boardId: number; boardName: string; laneName: string; completed: boolean; archived: boolean} | null;
};

/**
 * The links of card `cardId` (the caller already checked the viewer may read it), oldest first, at most
 * LINKS_PER_CARD. ONE statement: the other card's fields come only through a LEFT JOIN that needs its board readable.
 */
export async function linksOf(db: PrismaClient, workspaceId: number, cardId: number, userId: number): Promise<LinkOut[]> {
  const rows = await db.$queryRaw<LinkRow[]>`
    SELECT k.id, k.card_id, k.kind, o.id AS other_id, o.number, o.title, sb.id AS board_id, sb.name AS board_name, ol.name AS lane_name,
           (o.completed_at IS NOT NULL) AS completed,
           (o.archived_at IS NOT NULL OR ol.archived_at IS NOT NULL OR sb.archived_at IS NOT NULL) AS archived
    FROM card_links k
    JOIN cards o0 ON o0.id = CASE WHEN k.card_id = ${cardId}::int THEN k.linked_card_id ELSE k.card_id END AND o0.workspace_id = k.workspace_id
    LEFT JOIN boards sb ON sb.id = o0.board_id AND sb.workspace_id = o0.workspace_id AND ${readableBoardSql(userId)}
    LEFT JOIN cards o ON o.id = o0.id AND sb.id IS NOT NULL
    LEFT JOIN lanes ol ON ol.id = o.lane_id
    WHERE k.workspace_id = ${workspaceId} AND (k.card_id = ${cardId}::int OR k.linked_card_id = ${cardId}::int) AND k.kind IN ('relates', 'duplicates')
    ORDER BY k.id
    LIMIT ${LINKS_PER_CARD}`;
  return rows.map(r => ({
    id: r.id,
    kind: kindFrom(cardId, {cardId: r.card_id, kind: r.kind}),
    card:
      r.other_id === null || r.board_id === null
        ? null
        : {
            id: r.other_id,
            number: r.number,
            title: r.title ?? '',
            boardId: r.board_id,
            boardName: r.board_name ?? '',
            laneName: r.lane_name ?? '',
            completed: r.completed === true,
            archived: r.archived === true,
          },
  }));
}

/** The boards card `cardId` is mirrored on that the viewer may open (the source panel's "Mirrored on" list). */
export async function mirroredOn(db: PrismaClient, workspaceId: number, cardId: number, userId: number) {
  const rows = await db.$queryRaw<{id: number; board_id: number; board_name: string; lane_name: string}[]>`
    SELECT m.id, sb.id AS board_id, sb.name AS board_name, l.name AS lane_name
    FROM card_mirrors m
    JOIN cards c ON c.id = m.card_id AND c.workspace_id = m.workspace_id AND c.board_id <> m.board_id
    JOIN boards sb ON sb.id = m.board_id AND sb.workspace_id = m.workspace_id AND sb.archived_at IS NULL AND ${readableBoardSql(userId)}
    JOIN lanes l ON l.id = m.lane_id AND l.archived_at IS NULL
    WHERE m.workspace_id = ${workspaceId} AND m.card_id = ${cardId}::int
    ORDER BY m.id
    LIMIT ${MIRRORS_PER_CARD}`;
  return rows.map(r => ({id: r.id, boardId: r.board_id, boardName: r.board_name, laneName: r.lane_name}));
}

/* ---------------------------------------------------------------- mirrors */

type MirrorRow = {
  id: number;
  lane_id: number;
  position: string;
  card_id: number | null;
  board_id: number | null;
  board_name: string | null;
  number: number | null;
  title: string | null;
  priority: string | null;
  start_date: Date | null;
  due_date: Date | null;
  due_at: Date | null;
  completed_at: Date | null;
  checklist_total: number | null;
  checklist_done: number | null;
  comment_count: number | null;
  attachment_count: number | null;
  cover_color: string | null;
  cover_full: boolean | null;
};

/** A source card's face on the other board: the card face's fields (no votes, no aging: they belong to its own board). */
export type MirrorFace = {
  id: number;
  number: number | null;
  laneId: number;
  title: string;
  position: string;
  priority: string;
  startDate: string | null;
  dueDate: string | null;
  dueAt: string | null;
  completed: boolean;
  checklistTotal: number;
  checklistDone: number;
  commentCount: number;
  attachmentCount: number;
  archived: false;
  coverColor: string | null;
  coverFull: boolean;
  voteCount: 0;
} & FaceExtras;

/** One mirror on a board. `source` null: the viewer can't open the source card's board (nothing of it is sent). */
export type MirrorOut = {
  id: number;
  laneId: number;
  position: string;
  source: {cardId: number; boardId: number; boardName: string; card: MirrorFace} | null;
};

/**
 * The mirrors shown on board `boardId` (open lists only; a source that is archived, in an archived list or board, or
 * back on this very board is left out), in list then mirror order. ONE statement; the source card's columns come only
 * through LEFT JOINs that need its board readable by the viewer, so a mirror of a card they can't open carries its
 * id, list and position and nothing else. The source faces' labels, members and cover come from `faces` (the card
 * face read the caller already makes, in the same round trip as its own cards).
 */
export async function mirrorRows(db: PrismaClient, workspaceId: number, boardId: number, userId: number): Promise<MirrorRow[]> {
  return db.$queryRaw<MirrorRow[]>`
    SELECT m.id, m.lane_id, m.position, c.id AS card_id, sb.id AS board_id, sb.name AS board_name,
           CASE WHEN sb.card_numbers THEN c.number END AS number,
           c.title, c.priority, c.start_date, c.due_date, c.due_at, c.completed_at, c.checklist_total, c.checklist_done,
           c.comment_count, c.attachment_count, c.cover_color, c.cover_full
    FROM card_mirrors m
    JOIN lanes l ON l.id = m.lane_id AND l.board_id = m.board_id AND l.archived_at IS NULL
    JOIN cards c0 ON c0.id = m.card_id AND c0.workspace_id = m.workspace_id AND c0.archived_at IS NULL AND c0.board_id <> m.board_id
    JOIN boards b0 ON b0.id = c0.board_id AND b0.workspace_id = c0.workspace_id AND b0.archived_at IS NULL
    JOIN lanes l0 ON l0.id = c0.lane_id AND l0.archived_at IS NULL
    LEFT JOIN boards sb ON sb.id = b0.id AND ${readableBoardSql(userId)}
    LEFT JOIN cards c ON c.id = c0.id AND sb.id IS NOT NULL
    WHERE m.board_id = ${boardId} AND m.workspace_id = ${workspaceId}
    ORDER BY l.position COLLATE "C", l.id, m.position COLLATE "C", m.id
    LIMIT ${MIRRORS_PER_BOARD}`;
}

/** The readable source card ids of `rows`, for the card face read. */
export const mirrorSourceIds = (rows: MirrorRow[]) => rows.flatMap(r => (r.card_id !== null && r.board_id !== null ? [r.card_id] : []));

const EMPTY_FACE: FaceExtras = {labels: [], labelCount: 0, members: [], memberCount: 0, coverAttachmentId: null, votedByMe: false, parentId: null, subTotal: 0, subDone: 0};

/** The mirrors' wire shape, with the faces read for their source cards (a missing face is the empty one). */
export function mirrorsOut(rows: MirrorRow[], faces: Map<number, FaceExtras>): MirrorOut[] {
  return rows.map(r => {
    if (r.card_id === null || r.board_id === null) return {id: r.id, laneId: r.lane_id, position: r.position, source: null};
    const extras = faces.get(r.card_id) ?? EMPTY_FACE;
    return {
      id: r.id,
      laneId: r.lane_id,
      position: r.position,
      source: {
        cardId: r.card_id,
        boardId: r.board_id,
        boardName: r.board_name ?? '',
        card: {
          id: r.card_id,
          number: r.number,
          laneId: r.lane_id,
          title: r.title ?? '',
          position: r.position,
          priority: r.priority ?? 'none',
          startDate: dayOf(r.start_date),
          dueDate: dayOf(r.due_date),
          dueAt: r.due_at?.toISOString() ?? null,
          completed: r.completed_at !== null,
          checklistTotal: r.checklist_total ?? 0,
          checklistDone: r.checklist_done ?? 0,
          commentCount: r.comment_count ?? 0,
          attachmentCount: r.attachment_count ?? 0,
          archived: false,
          coverColor: r.cover_color,
          coverFull: r.cover_full === true,
          voteCount: 0,
          // Votes belong to the source's own board: never shown on a mirror.
          ...extras,
          labels: [...extras.labels],
          members: [...extras.members],
          votedByMe: false,
          // Its parent (sub-cards.md) is a card of the source's board: no "Sub-card" mark on the mirror (its progress shows).
          parentId: null,
        },
      },
    };
  });
}

/** A board's mirrors in full (rows, then their faces): for a caller that has no card face read of its own. */
export async function mirrorsOf(db: PrismaClient, workspaceId: number, boardId: number, userId: number): Promise<MirrorOut[]> {
  const rows = await mirrorRows(db, workspaceId, boardId, userId);
  const ids = mirrorSourceIds(rows);
  return mirrorsOut(rows, ids.length ? await faceExtras(db, workspaceId, ids) : new Map());
}
