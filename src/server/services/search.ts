import {problem} from '../../platform/guards';
import {dbLimited} from '../soft-limit';
import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {parseCardNumber} from '../card-number';
import {isBlankQuery, MIN_TERM_LENGTH, parseSearchQuery, problemMessage, wordsOf} from '../../lib/search-query';
import {afterCursor, decodeCursor, encodeCursor, matchedInOf, matchSql, ORDER_SQL, searchConditions, type SearchOrder, snippetText} from '../search-sql';
import {membership, notFound, rankOf} from '../workspaces';
import {invalid, likeEscape} from '../validation';
import type {SiteReq} from './request';

/**
 * Card search in one workspace (roadmap item 7, docs/product/features/advanced-search.md): the core the website's
 * `GET /workspaces/:id/search` (routes/search.ts) and the token clients' search (`mobile/v1/`, the MCP server) share.
 * Moved here from routes/search.ts as it was (roadmap item 21). The visitor's workspace membership is in every query;
 * private boards only with a seat or as a workspace owner/admin; another user's Inbox never; people as id, name and
 * role, never an email. `q` is parsed by `src/lib/search-query.ts` (words, "phrases", -exclusions, `key:value`
 * operators) into fixed SQL fragments with parameters (`src/server/search-sql.ts`); keyset pages of 20.
 */

/** What a search takes: the raw strings of the query (`q` at most 1000 characters, cut by the caller). */
export type SearchInput = {q: string; order: string; before: string; today: string};

const SEARCH_CARDS = 20;
/** Searches per user per minute (the ILIKE scan is the costly read here). */
const SEARCH_PER_MINUTE = 90;

/**
 * True when this search is one too many. Counted in the database (soft-limit.ts dbLimited), so a parallel burst cannot
 * pass the cap the way it could with the Site Cache's read-then-write count (API-3 / MAP-11).
 */
function searchLimited(db: PrismaClient, userId: number) {
  return dbLimited(db, userId, 'search', SEARCH_PER_MINUTE, 60);
}
const SEARCH_SIDE = 8;
/** Labels shown on one result. */
const RESULT_LABELS = 6;

const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** A YYYY-MM-DD within about two days of the server's (any time zone), else null. */
function visitorDay(raw: unknown, now = Date.now()): string | null {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw || Math.abs(parsed.getTime() - now) > 2 * 86_400_000) return null;
  return raw;
}

type CardHit = {
  id: number;
  number: number | null;
  title: string;
  board_id: number;
  board_name: string;
  lane_name: string;
  due_date: Date | null;
  completed_at: Date | null;
  priority: string;
  updated_at: Date;
  archived: boolean;
  labels: {id: number; name: string; colorHex: string}[] | null;
  matched_in: string | null;
  snippet: string | null;
  snippet_from: number;
  body_length: number;
};

const cardOut = (r: CardHit) => ({
  id: r.id,
  number: r.number,
  title: r.title,
  boardId: r.board_id,
  boardName: r.board_name,
  laneName: r.lane_name,
  dueDate: dayOf(r.due_date),
  completed: r.completed_at !== null,
  priority: r.priority,
  archived: r.archived === true,
  labels: (r.labels ?? []).map(l => ({id: l.id, name: l.name, colorHex: l.colorHex})),
  matchedIn: matchedInOf(r.matched_in),
  snippet: snippetText(r.snippet, Number(r.snippet_from), Number(r.body_length)),
});

export async function searchCards(c: SiteReq, workspaceId: number | undefined, input: SearchInput) {
  const db = c.var.db;
  const userId = c.var.viewer.id!;
  if (!workspaceId) return notFound(c);
  // Membership first (a stranger's probe counts nothing and learns nothing about the input rules).
  const member = await membership(db, workspaceId, userId);
  if (!member) return notFound(c);

  const parsed = parseSearchQuery(input.q);
  if (parsed.problem) return invalid(c, {q: {code: parsed.problem.code, message: problemMessage(parsed.problem)}});
  if (input.order !== '' && input.order !== 'updated' && input.order !== 'due') {
    return invalid(c, {order: {code: 'invalid', message: 'Order by updated or due.'}});
  }
  const order: SearchOrder = input.order === 'due' ? 'due' : 'updated';
  const cursor = input.before ? decodeCursor(input.before, order) : null;
  if (input.before && !cursor) return invalid(c, {before: {code: 'invalid', message: 'Start again from the first page.'}});
  let today = new Date().toISOString().slice(0, 10);
  if (input.today) {
    const day = visitorDay(input.today);
    if (!day) return invalid(c, {today: {code: 'invalid', message: 'Use a date like 2026-05-01.'}});
    today = day;
  }
  const firstPage = cursor === null;
  // `#42` or `42` (the whole query, no operators): the cards numbered 42 on each board, shown first on page 1 and
  // left out of the text hits on EVERY page (so one never comes back on page 2). A one-digit number is not a text
  // search: only the numbered probe runs for it.
  const cardNumber = parsed.operators.length === 0 ? parseCardNumber(parsed.text) : null;
  const wanted = firstPage ? cardNumber : null;
  const blank = isBlankQuery(parsed);
  if (blank && wanted === null) return c.json({cards: [], boards: [], people: [], nextBefore: null});
  if (await searchLimited(db, userId)) {
    c.header('Retry-After', '30');
    return c.json(problem('rate_limited', 'Too many searches. Wait a moment and try again.'), 429);
  }
  const seesAll = rankOf(member.role) >= 3;
  // Boards and people (the palette's quick results) match the plain words, on the first page of a query without operators.
  const words = wordsOf(parsed);
  const sidePattern = firstPage && parsed.operators.length === 0 && words.length >= MIN_TERM_LENGTH ? `%${likeEscape(words)}%` : null;

  // The visitor's access rule, the same as boardAccess(): their workspace (checked above and in the where), never
  // another user's Inbox, private boards only with a seat or as a workspace owner/admin.
  const access = Prisma.sql`c.workspace_id = ${workspaceId} AND b.archived_at IS NULL
    AND (b.inbox_of IS NULL OR b.inbox_of = ${userId})
    AND (${seesAll}::boolean OR b.visibility <> 'private' OR b.inbox_of = ${userId}
         OR EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = b.id AND bm.user_id = ${userId}))`;
  const conds = [access, ...searchConditions(parsed, {workspaceId, userId, today})];
  if (cardNumber !== null) conds.push(Prisma.sql`c.number IS DISTINCT FROM ${cardNumber}::int`);
  const after = afterCursor(cursor);
  if (after) conds.push(after);
  const match = matchSql(parsed);
  const sort = ORDER_SQL[order];

  // One round: cards, boards, people, numbered cards in parallel (each ONE bounded query).
  const [cards, boards, people, numbered] = await Promise.all([
    blank
      ? Promise.resolve([] as CardHit[])
      : db.$queryRaw<CardHit[]>`
      SELECT p.id, p.number, p.title, p.board_id, p.board_name, p.lane_name, p.due_date, p.completed_at, p.priority, p.updated_at, p.archived,
        (SELECT json_agg(x) FROM (
           SELECT lb.id, lb.name, lb.color_hex AS "colorHex" FROM card_labels cl JOIN labels lb ON lb.id = cl.label_id
           WHERE cl.card_id = p.id AND lb.board_id = p.board_id ORDER BY lb.id LIMIT ${RESULT_LABELS}
        ) x) AS labels,
        ${match.select}
      FROM (
        SELECT c.id, c.number, c.title, c.description_md, c.workspace_id, c.board_id, b.name AS board_name, l.name AS lane_name,
               c.due_date, c.completed_at, c.priority, c.updated_at, (c.archived_at IS NOT NULL OR l.archived_at IS NOT NULL) AS archived
        FROM cards c
        JOIN boards b ON b.id = c.board_id AND b.workspace_id = c.workspace_id
        JOIN lanes l ON l.id = c.lane_id
        WHERE ${Prisma.join(conds, ' AND ')}
        ORDER BY ${sort.inner}
        LIMIT ${SEARCH_CARDS + 1}
      ) p
      ${match.join}
      ORDER BY ${sort.outer}`,
    sidePattern
      ? db.$queryRaw<{id: number; name: string; visibility: string}[]>`
          SELECT b.id, b.name, b.visibility
          FROM boards b
          WHERE b.workspace_id = ${workspaceId} AND b.archived_at IS NULL AND b.inbox_of IS NULL
            AND (${seesAll}::boolean OR b.visibility <> 'private'
                 OR EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = b.id AND bm.user_id = ${userId}))
            AND b.name ILIKE ${sidePattern}
          ORDER BY b.id DESC
          LIMIT ${SEARCH_SIDE}`
      : Promise.resolve([]),
    sidePattern
      ? db.$queryRaw<{id: number; name: string; role: string}[]>`
          SELECT u.id, u.name, wm.role
          FROM workspace_members wm
          JOIN users u ON u.id = wm.user_id
          WHERE wm.workspace_id = ${workspaceId} AND u.status = 'active' AND u.name ILIKE ${sidePattern}
          ORDER BY u.name, u.id
          LIMIT ${SEARCH_SIDE}`
      : Promise.resolve([]),
    // Same visibility rule as the text search; one probe of the unique index per board of the workspace.
    wanted === null
      ? Promise.resolve([] as CardHit[])
      : db.$queryRaw<CardHit[]>`
          SELECT c.id, c.number, c.title, c.board_id, b.name AS board_name, l.name AS lane_name, c.due_date, c.completed_at, c.priority,
                 c.updated_at, false AS archived, NULL AS labels, NULL AS matched_in, NULL AS snippet, 0 AS snippet_from, 0 AS body_length
          FROM boards b
          JOIN LATERAL (
            SELECT id, number, title, lane_id, board_id, due_date, completed_at, priority, updated_at
            FROM cards
            WHERE board_id = b.id AND number = ${wanted}::int AND workspace_id = b.workspace_id AND archived_at IS NULL
          ) c ON true
          JOIN lanes l ON l.id = c.lane_id
          WHERE b.workspace_id = ${workspaceId} AND l.archived_at IS NULL AND b.archived_at IS NULL
            AND (b.inbox_of IS NULL OR b.inbox_of = ${userId})
            AND (${seesAll}::boolean OR b.visibility <> 'private' OR b.inbox_of = ${userId}
                 OR EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = b.id AND bm.user_id = ${userId}))
          ORDER BY b.id DESC
          LIMIT ${SEARCH_SIDE}`,
  ]);
  // The numbered hits come first, then the text hits (which never hold card #N, see above; the id check is a safety
  // net). The cursor comes from the LAST text hit read for this page.
  const seen = new Set(numbered.map(h => h.id));
  const more = cards.length > SEARCH_CARDS;
  const read = cards.slice(0, SEARCH_CARDS);
  const text = read.filter(h => !seen.has(h.id));
  const last = read.at(-1);
  const nextBefore =
    more && last ? encodeCursor(order === 'updated' ? {order, at: last.updated_at.getTime(), id: last.id} : {order, due: dayOf(last.due_date), id: last.id}) : null;
  return c.json({
    cards: [...numbered, ...text].map(cardOut),
    boards,
    people,
    nextBefore,
  });
}
