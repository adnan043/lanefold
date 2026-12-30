import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {requireAuth, withDb, withViewer} from '../../platform/guards';
import {membership} from '../workspaces';
import {searchCards} from '../services/search';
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

/** Longest `q` the route reads; the parser refuses anything over 200 characters (after spaces collapse) in words. */
const MAX_RAW_QUERY = 1000;
const MY_DAY_CAP = 200;

const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/* ---------------------------------------------------------------- search */

const searchQuery = validator('query', value => ({
  q: typeof value.q === 'string' ? value.q.slice(0, MAX_RAW_QUERY) : '',
  order: typeof value.order === 'string' ? value.order : '',
  before: typeof value.before === 'string' ? value.before : '',
  today: typeof value.today === 'string' ? value.today : '',
}));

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
  .get('/workspaces/:id/search', searchQuery, withViewer, requireAuth, withDb, noStore, async c => searchCards(c, idOf(c.req.param('id')), c.req.valid('query')))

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
