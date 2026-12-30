import type {PrismaClient} from '../../generated/prisma/client';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {dbLimited} from '../soft-limit';
import {membership} from '../workspaces';
import {seeableBoards} from './boards';
import {nameable, type Ctx, type Seatable} from './card-detail';

/**
 * What the token clients' API (`src/server/mobile/v1/`: the MCP server, roadmap item 21) needs beyond the shared
 * operations: its rate limits, the demo refusal, and turning the NAMES a person or an AI types (a list, a label, a
 * person, a board) into ids. Every lookup here runs only after the caller proved access to the board or card it reads
 * (`boardFor` / `cardCtx`), reads that board's or card's own rows with the workspace in the `where`, and answers names
 * only: never an email.
 */

/** Calls one person may make a minute through the token clients' API: reads, and writes. */
export const TOKEN_CLIENT_LIMITS = {read: 120, write: 60} as const;

/**
 * True when this call is one too many for this person this minute (counted in the database, so a parallel burst
 * cannot pass it: soft-limit.ts `dbLimited`). Reads and writes are counted apart.
 */
export function tokenClientLimited(db: PrismaClient, userId: number, kind: 'read' | 'write'): Promise<boolean> {
  return dbLimited(db, userId, kind === 'read' ? 'api-read' : 'api-write', TOKEN_CLIENT_LIMITS[kind], 60);
}

/** The store's read-only demo admin (ROADMAP D11): every token-client write refuses it, as the website's do. */
export {isDemoViewer, refuseDemo};

/** The website's input rules, so a token client's fields are checked exactly as the website's (validation.ts). */
export {idOf, invalid, queryText, textField, type FieldError} from '../validation';
export {parseSubCardBody} from '../sub-cards';
export {LINK_KINDS, type LinkKind} from '../card-links';

export type Named = {id: number; name: string};
export type NameRef = string | number;
/** The refusal for a name that matches nothing or more than one thing, with the choices to pick from (names only). */
export type NameRefusal = {
  status: 422;
  body: {error: string; message: string; fields: Record<string, string>; fieldCodes: Record<string, string>; choices: Named[]};
};
const CHOICES_SHOWN = 50;

/**
 * Picks `ref` (an id, or a name matched without case and outer spaces) among `options`, the things the caller may name.
 * A name that matches several is refused with those matches; an unknown one with every choice (up to 50).
 */
export function pickNamed(field: string, what: string, ref: NameRef, options: Named[]): {id: number; name: string} | NameRefusal {
  const refuse = (code: string, message: string, choices: Named[]): NameRefusal => ({
    status: 422,
    body: {error: 'invalid_input', message, fields: {[field]: message}, fieldCodes: {[field]: code}, choices: choices.slice(0, CHOICES_SHOWN)},
  });
  if (typeof ref === 'number') {
    const hit = options.find(o => o.id === ref);
    return hit ?? refuse('unknown', `No ${what} with id ${ref} here. Pick one of the choices.`, options);
  }
  const wanted = ref.trim().toLowerCase();
  const hits = options.filter(o => o.name.trim().toLowerCase() === wanted);
  if (hits.length === 1) return hits[0]!;
  if (hits.length > 1) return refuse('ambiguous', `More than one ${what} is called "${ref.trim()}". Use its id.`, hits);
  return refuse('unknown', `No ${what} called "${ref.trim()}" here. Pick one of the choices.`, options);
}
export const isNameRefusal = (r: Named | NameRefusal): r is NameRefusal => 'status' in r;

type BoardScope = {workspaceId: number; boardId: number};

/** The board's open lists, in board order (at most 50, as the board answer). Call after `boardFor` / `cardCtx`. */
export function boardLists(db: PrismaClient, {workspaceId, boardId}: BoardScope): Promise<Named[]> {
  return db.lane.findMany({
    where: {workspaceId, boardId, archivedAt: null},
    orderBy: [{position: 'asc'}, {id: 'asc'}],
    take: 50,
    select: {id: true, name: true},
  });
}

/** The board's labels (at most 50, a board's cap). Call after `boardFor` / `cardCtx`. */
export function boardLabels(db: PrismaClient, {workspaceId, boardId}: BoardScope): Promise<Named[]> {
  return db.label.findMany({where: {workspaceId, boardId}, orderBy: {id: 'asc'}, take: 50, select: {id: true, name: true}});
}

/**
 * The people this card may name (assign): active workspace members who can see its board and guests seated on it
 * (card-detail.ts `nameable`, the website's rule). Names only, at most 200. Call after `cardCtx`, or `boardFor` for a
 * card about to be made on that board (`seatableBoard`).
 */
export function cardPeople(db: PrismaClient, ctx: Seatable): Promise<Named[]> {
  return db.$queryRaw<Named[]>`
    SELECT u.id, u.name FROM (${nameable(ctx)}) p JOIN users u ON u.id = p.user_id
    WHERE u.status = 'active'
    ORDER BY u.name, u.id
    LIMIT 200`;
}

/** A board's `Seatable` from `boardFor`'s access: its Inbox is only ever the viewer's own. */
export const seatableBoard = (userId: number, boardId: number, access: {workspaceId: number; inbox: boolean; visibility: string; guest: boolean}): Seatable => ({
  workspaceId: access.workspaceId,
  boardId,
  inboxOf: access.inbox ? userId : null,
  access: {visibility: access.visibility, guest: access.guest},
});

/** The card's assignees by name (also people who have since left: they can still be taken off). Call after `cardCtx`. */
export function cardMembers(db: PrismaClient, ctx: Ctx): Promise<Named[]> {
  return db.$queryRaw<Named[]>`
    SELECT u.id, u.name FROM card_members cm JOIN users u ON u.id = cm.user_id
    WHERE cm.card_id = ${ctx.cardId}::int AND cm.workspace_id = ${ctx.workspaceId}::int
    ORDER BY u.name, u.id
    LIMIT 50`;
}

/**
 * The open boards of a workspace this person may see (their membership in the same request; private boards only with
 * a seat or as a workspace owner/admin: the board list's rule). At most 100. Empty when they are not a member.
 */
export async function workspaceBoards(db: PrismaClient, userId: number, workspaceId: number): Promise<Named[]> {
  const member = await membership(db, workspaceId, userId);
  if (!member) return [];
  return db.board.findMany({
    where: {workspaceId, archivedAt: null, inboxOf: null, ...seeableBoards(userId, member.rank)},
    orderBy: {id: 'desc'},
    take: 100,
    select: {id: true, name: true},
  });
}

/** The open card at the end of a list, other than `exceptId` (the position "bottom" is right after it). Call after access. */
export async function lastCardOf(db: PrismaClient, {workspaceId}: {workspaceId: number}, laneId: number, exceptId: number | null): Promise<number | null> {
  const row = await db.card.findFirst({
    where: {workspaceId, laneId, archivedAt: null, ...(exceptId === null ? {} : {id: {not: exceptId}})},
    orderBy: [{position: 'desc'}, {id: 'desc'}],
    select: {id: true},
  });
  return row?.id ?? null;
}

/** The names of a card's list and board, for a compact answer (the card's own workspace in the `where`). */
export async function placeOf(db: PrismaClient, ctx: Ctx): Promise<{listName: string | null; boardName: string | null}> {
  const rows = await db.$queryRaw<{list_name: string | null; board_name: string | null}[]>`
    SELECT l.name AS list_name, b.name AS board_name
    FROM cards c JOIN lanes l ON l.id = c.lane_id JOIN boards b ON b.id = c.board_id
    WHERE c.id = ${ctx.cardId}::int AND c.workspace_id = ${ctx.workspaceId}::int AND b.workspace_id = ${ctx.workspaceId}::int
    LIMIT 1`;
  return {listName: rows[0]?.list_name ?? null, boardName: rows[0]?.board_name ?? null};
}

