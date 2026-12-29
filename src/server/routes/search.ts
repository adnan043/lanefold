import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {dbLimited} from '../soft-limit';
import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {parseCardNumber} from '../card-number';
import {isBlankQuery, MIN_TERM_LENGTH, parseSearchQuery, problemMessage, wordsOf} from '../../lib/search-query';
import {afterCursor, decodeCursor, encodeCursor, matchedInOf, matchSql, ORDER_SQL, searchConditions, type SearchOrder, snippetText} from '../search-sql';
import {membership, notFound, rankOf} from '../workspaces';
import {idOf, invalid, likeEscape} from '../validation';

/**
 * Phase 3: search and My Day; roadmap item 7: advanced search (docs/product/features/advanced-search.md).
 * Mounted ONCE at `/` in `app.ts`.
 *
 *   GET  /workspaces/:id/search?q=&order=&before=&today=   cards (title, description, comments, checklist items,
 *                                                           attachment names, operators), boards and people names
 *   GET  /my-day?today=YYYY-MM-DD                          cards assigned to me across every workspace I am in
 *
 * Access: the visitor's workspace membership is in EVERY query (a join on `workspace_members`, or the
 * `membership()` guard); private boards only for board members and workspace owners/admins; another user's
 * Inbox never. People are answered as id, name and workspace role: NEVER an email address.
 *
 * `q` is parsed by `src/lib/search-query.ts` (words, "phrases", -exclusions, `key:value` operators) and each condition
 * becomes a fixed SQL fragment (`src/server/search-sql.ts`); values are parameters, never SQL text. Text search is
 * bounded ILIKE (wildcards escaped with `likeEscape`). Trigram GIN indexes (migrations `search_trigram` and
 * `advanced_search`, only when the database allows pg_trgm) speed it up; the query is the same and correct without
 * them. It is always scoped to ONE workspace, capped at 20 cards per page and keyset-paged in the chosen order
 * (recently updated, or due date).
 */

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
/** Longest `q` the route reads; the parser refuses anything over 200 characters (after spaces collapse) in words. */
const MAX_RAW_QUERY = 1000;
const MY_DAY_CAP = 200;

const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** A YYYY-MM-DD within about two days of the server's (any time zone), else null. */
function visitorDay(raw: unknown, now = Date.now()): string | null {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw || Math.abs(parsed.getTime() - now) > 2 * 86_400_000) return null;
  return raw;
}

/* ---------------------------------------------------------------- search */

const searchQuery = validator('query', value => ({
  q: typeof value.q === 'string' ? value.q.slice(0, MAX_RAW_QUERY) : '',
  order: typeof value.order === 'string' ? value.order : '',
  before: typeof value.before === 'string' ? value.before : '',
  today: typeof value.today === 'string' ? value.today : '',
}));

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

/* --------------------------------------------------------------- my day */

const todayQuery = validator('query', (value, c) => {
  const now = Date.now();
  const raw = value.today;
  if (raw === undefined || raw === '') return {today: new Date(now).toISOString().slice(0, 10)};
  const ok = typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const parsed = ok ? new Date(`${raw}T00:00:00.000Z`) : null;
  // The visitor's own calendar day: any time zone is within about a day of the server's UTC day.
  if (!parsed || parsed.toISOString().slice(0, 10) !== raw || Math.abs(parsed.getTime() - now) > 2 * 86_400_000) {
    return invalid(c, {today: {code: 'invalid', message: 'Use a date like 2026-05-01.'}});
  }
  return {today: raw as string};
});

type DayRow = {
  id: number;
  number: number | null;
  title: string;
  priority: string;
  due_date: Date | null;
  due_at: Date | null;
  workspace_id: number;
  workspace_name: string;
  board_id: number;
  board_name: string;
  lane_name: string;
  completed: boolean;
};

const addDays = (day: string, n: number) => new Date(new Date(`${day}T00:00:00.000Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The My Day group of a card. FE-2: a card with a due TIME is overdue once that time has passed (`dueAt < now`), even
 * on its own day; a card with a due day only is overdue from the day after (`due < today`, the visitor's own day).
 */
export function groupOf(due: string | null, today: string, weekEnd: string, dueAt: Date | null = null, now: number = Date.now()): 'overdue' | 'today' | 'next7' | 'later' | 'none' {
  if (!due) return 'none';
  if (dueAt ? dueAt.getTime() < now : due < today) return 'overdue';
  if (due === today) return 'today';
  return due <= weekEnd ? 'next7' : 'later';
}

export const searchRoutes = new Hono()
  /* ------------------------------------------------------------ search */
  .get('/workspaces/:id/search', searchQuery, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const workspaceId = idOf(c.req.param('id'));
    if (!workspaceId) return notFound(c);
    const input = c.req.valid('query');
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
  })

  /* ------------------------------------------------------------ my day */
  .get('/my-day', todayQuery, withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const {today} = c.req.valid('query');
    const weekEnd = addDays(today, 7);
    const now = Date.now();
    // ONE query: my assignments, in workspaces I am still in, on boards I may see (the visibility rule of
    // boardAccess() in SQL), never another user's Inbox. Index: card_members(user_id, workspace_id, card_id).
    // A card done in the last day stays (shown ticked, with an Archive button) so ticking it leaves it in place;
    // older done cards (a board's Done lane is rarely archived) stay out, or every card ever finished would come back.
    // Done cards sort last so open cards always fit the cap. Archiving the card, its lane or its board drops it.
    const rows = await c.var.db.$queryRaw<DayRow[]>`
      SELECT c.id, c.number, c.title, c.priority, c.due_date, c.due_at, c.workspace_id, w.name AS workspace_name,
             c.board_id, b.name AS board_name, l.name AS lane_name, (c.completed_at IS NOT NULL) AS completed
      FROM card_members cm
      JOIN cards c ON c.id = cm.card_id AND c.workspace_id = cm.workspace_id
      JOIN workspace_members wm ON wm.workspace_id = c.workspace_id AND wm.user_id = ${userId}
      JOIN workspaces w ON w.id = c.workspace_id AND w.archived_at IS NULL
      JOIN boards b ON b.id = c.board_id AND b.workspace_id = c.workspace_id
      JOIN lanes l ON l.id = c.lane_id
      WHERE cm.user_id = ${userId} AND c.archived_at IS NULL AND l.archived_at IS NULL AND b.archived_at IS NULL
        AND (c.completed_at IS NULL OR c.completed_at > now() - interval '1 day')
        AND (b.inbox_of IS NULL OR b.inbox_of = ${userId})
        AND (wm.role IN ('owner', 'admin') OR b.visibility <> 'private' OR b.inbox_of = ${userId}
             OR EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = b.id AND bm.user_id = ${userId}))
      ORDER BY (c.completed_at IS NOT NULL), c.due_date ASC NULLS LAST, c.id DESC
      LIMIT ${MY_DAY_CAP + 1}`;
    // Done-last only decides which cards fit the cap; the list itself is by due date, so ticking a card leaves it in
    // place instead of dropping it to the bottom of its group.
    const time = (d: Date | null) => (d ? d.getTime() : Infinity);
    const page = rows.slice(0, MY_DAY_CAP).sort((a, b) => time(a.due_date) - time(b.due_date) || b.id - a.id);
    return c.json({
      today,
      // Only an OPEN card left out counts (done ones sort last, so the first one cut tells).
      truncated: rows.length > MY_DAY_CAP && !rows[MY_DAY_CAP].completed,
      items: page.map(r => {
        const due = dayOf(r.due_date);
        return {
          id: r.id,
          number: r.number,
          title: r.title,
          priority: r.priority,
          dueDate: due,
          dueAt: r.due_at?.toISOString() ?? null,
          group: groupOf(due, today, weekEnd, r.due_at, now),
          workspaceId: r.workspace_id,
          workspaceName: r.workspace_name,
          boardId: r.board_id,
          boardName: r.board_name,
          laneName: r.lane_name,
          completed: r.completed,
        };
      }),
    });
  });
