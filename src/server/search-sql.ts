import {Prisma} from '../generated/prisma/client';
import {MIN_BODY_TERM_LENGTH, type ParsedQuery, primaryTerm, type SearchOperator, type SearchTerm} from '../lib/search-query';
import {likeEscape} from './validation';

/**
 * Advanced search (docs/product/features/advanced-search.md): the parsed query (src/lib/search-query.ts) turned into
 * SQL. Every condition is a FIXED fragment from the maps below; values only ever travel as parameters of the tagged
 * `Prisma.sql` (never pasted into the text), and names (columns, sort order) come from this file only.
 *
 * The fragments read the aliases of the card query in routes/search.ts: `c` cards, `b` boards, `l` lanes.
 */

export type SearchOrder = 'updated' | 'due';
export const SEARCH_ORDERS: readonly SearchOrder[] = ['updated', 'due'];

export type SearchContext = {workspaceId: number; userId: number; /** The visitor's day, YYYY-MM-DD. */ today: string};

/** `%word%`, wildcards in the word escaped (ILIKE's default escape is the backslash). */
const patternOf = (text: string) => `%${likeEscape(text)}%`;

/** One word or phrase that must be found: the title, or (3+ characters) the description, a comment, a checklist item or an attachment name. */
function termFound(term: SearchTerm, ctx: SearchContext): Prisma.Sql {
  const p = patternOf(term.text);
  if (term.text.length < MIN_BODY_TERM_LENGTH) return Prisma.sql`c.title ILIKE ${p}`;
  // `= ANY(ARRAY(subquery))`: each subquery is an InitPlan planned on its own (its trigram index when there is one) and
  // run at most ONCE, only when the title and description did not already match; never once per card. Measured against
  // `IN (subquery)` (a hashed subplan inside the OR) and one UNION of all sources: equal or faster in every case.
  return Prisma.sql`(c.title ILIKE ${p} OR c.description_md ILIKE ${p}
    OR c.id = ANY (ARRAY(SELECT cm.card_id FROM comments cm WHERE cm.workspace_id = ${ctx.workspaceId} AND cm.body_md ILIKE ${p}))
    OR c.id = ANY (ARRAY(SELECT ck.card_id FROM checklist_items ci JOIN checklists ck ON ck.id = ci.checklist_id
                         WHERE ci.workspace_id = ${ctx.workspaceId} AND ci.text ILIKE ${p}))
    OR c.id = ANY (ARRAY(SELECT a.card_id FROM attachments a
                         WHERE a.workspace_id = ${ctx.workspaceId} AND a.card_id IS NOT NULL AND a.ready AND a.name ILIKE ${p})))`;
}

/** An excluded word or phrase: not in the title, nor (3+ characters) in the description. */
function termExcluded(term: SearchTerm): Prisma.Sql {
  const p = patternOf(term.text);
  if (term.text.length < MIN_BODY_TERM_LENGTH) return Prisma.sql`c.title NOT ILIKE ${p}`;
  return Prisma.sql`NOT (c.title ILIKE ${p} OR c.description_md ILIKE ${p})`;
}

const FIXED: Record<string, Prisma.Sql> = {
  'is:open': Prisma.sql`c.completed_at IS NULL`,
  'is:done': Prisma.sql`c.completed_at IS NOT NULL`,
  'is:archived': Prisma.sql`(c.archived_at IS NOT NULL OR l.archived_at IS NOT NULL)`,
  'has:attachments': Prisma.sql`c.attachment_count > 0`,
  'has:checklist': Prisma.sql`c.checklist_total > 0`,
  'has:cover': Prisma.sql`(c.cover_file_id IS NOT NULL OR c.cover_color IS NOT NULL)`,
  'has:description': Prisma.sql`c.description_md <> ''`,
  'has:due': Prisma.sql`c.due_date IS NOT NULL`,
  'due:none': Prisma.sql`c.due_date IS NULL`,
};

/** The SQL of one operator, true or false for every card (never NULL, so NOT works). */
function operatorSql(op: SearchOperator, ctx: SearchContext): Prisma.Sql {
  const fixed = FIXED[`${op.key}:${op.value}`];
  if (fixed) return fixed;
  const today = ctx.today;
  switch (op.key) {
    case 'board':
      return Prisma.sql`b.name ILIKE ${patternOf(op.value)}`;
    case 'list':
      return Prisma.sql`l.name ILIKE ${patternOf(op.value)}`;
    case 'label':
      return Prisma.sql`EXISTS (SELECT 1 FROM card_labels cl JOIN labels lb ON lb.id = cl.label_id
                                WHERE cl.card_id = c.id AND lb.board_id = c.board_id AND lb.name ILIKE ${patternOf(op.value)})`;
    case 'member':
      // People by NAME only (never an email), and only people on the card.
      return op.value === 'me'
        ? Prisma.sql`EXISTS (SELECT 1 FROM card_members cmb WHERE cmb.card_id = c.id AND cmb.user_id = ${ctx.userId})`
        : Prisma.sql`EXISTS (SELECT 1 FROM card_members cmb JOIN users u ON u.id = cmb.user_id
                             WHERE cmb.card_id = c.id AND u.name ILIKE ${patternOf(op.value)})`;
    case 'priority':
      return Prisma.sql`c.priority = ${op.value}`;
    case 'due':
      switch (op.value) {
        case 'overdue':
          // As My Day: a due TIME has passed, or a due DAY only is before the visitor's day; done cards are not overdue.
          return Prisma.sql`(c.completed_at IS NULL AND c.due_date IS NOT NULL AND COALESCE(c.due_at < now(), c.due_date < ${today}::date))`;
        case 'today':
          return Prisma.sql`COALESCE(c.due_date = ${today}::date, false)`;
        // Today through 7 / 28 days ahead, both ends included (My Day's "Next 7 days" window).
        case 'week':
          return Prisma.sql`COALESCE(c.due_date BETWEEN ${today}::date AND ${today}::date + 7, false)`;
        case 'month':
          return Prisma.sql`COALESCE(c.due_date BETWEEN ${today}::date AND ${today}::date + 28, false)`;
      }
  }
  // The parser only lets known values through; anything else matches nothing.
  return Prisma.sql`false`;
}

/** Every condition of the query (words, operators, the archived rule), joined with AND. */
export function searchConditions(parsed: ParsedQuery, ctx: SearchContext): Prisma.Sql[] {
  const conds: Prisma.Sql[] = [];
  for (const term of parsed.terms) conds.push(term.negated ? termExcluded(term) : termFound(term, ctx));
  for (const op of parsed.operators) conds.push(op.negated ? Prisma.sql`NOT COALESCE(${operatorSql(op, ctx)}, false)` : operatorSql(op, ctx));
  // Archived cards (and cards of an archived list) only with is:archived.
  if (!parsed.operators.some(op => op.key === 'is' && op.value === 'archived' && !op.negated)) {
    conds.push(Prisma.sql`c.archived_at IS NULL AND l.archived_at IS NULL`);
  }
  return conds;
}

/* ------------------------------------------------------------------ order and keyset cursor */

export type SearchCursor = {order: 'updated'; at: number; id: number} | {order: 'due'; due: string | null; id: number};

/** 9999-12-31T23:59:59.999Z: the last moment a cursor may name. */
export const MAX_CURSOR_MS = 253_402_300_799_999;

/** `u<ms>.<id>` (recently updated) or `d<YYYY-MM-DD|n>.<id>` (due date): opaque to the app. */
export function encodeCursor(cursor: SearchCursor): string {
  return cursor.order === 'updated' ? `u${cursor.at}.${cursor.id}` : `d${cursor.due ?? 'n'}.${cursor.id}`;
}

/** The cursor, or null when it is malformed or belongs to the other order. */
export function decodeCursor(raw: string, order: SearchOrder): SearchCursor | null {
  const updated = /^u(\d{1,15})\.(\d{1,10})$/.exec(raw);
  const due = /^d(\d{4}-\d{2}-\d{2}|n)\.(\d{1,10})$/.exec(raw);
  const id = Number((updated ?? due)?.[2]);
  if (!Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) return null;
  if (order === 'updated' && updated) {
    const at = Number(updated[1]);
    // Postgres takes timestamps up to the end of year 9999; a made-up bigger one would fail the cast (a 500).
    return Number.isSafeInteger(at) && at <= MAX_CURSOR_MS ? {order, at, id} : null;
  }
  if (order === 'due' && due) {
    const day = due[1] === 'n' ? null : due[1]!;
    // A real calendar day in years 0001 to 9999 (Postgres refuses year 0000 as a date).
    if (day !== null && (day < '0001-01-01' || new Date(`${day}T00:00:00.000Z`).toISOString().slice(0, 10) !== day)) return null;
    return {order, due: day, id};
  }
  return null;
}

/** The keyset condition after `cursor` (none on the first page). */
export function afterCursor(cursor: SearchCursor | null): Prisma.Sql | null {
  if (!cursor) return null;
  if (cursor.order === 'updated') return Prisma.sql`(c.updated_at, c.id) < (${new Date(cursor.at).toISOString()}::timestamptz, ${cursor.id}::int)`;
  // Soonest due first, no due date last; ties by id.
  return cursor.due === null
    ? Prisma.sql`(c.due_date IS NULL AND c.id > ${cursor.id}::int)`
    : Prisma.sql`(c.due_date > ${cursor.due}::date OR (c.due_date = ${cursor.due}::date AND c.id > ${cursor.id}::int) OR c.due_date IS NULL)`;
}

/** ORDER BY for the inner query (`c`) and the outer one (`p`), from this fixed map only. */
export const ORDER_SQL: Record<SearchOrder, {inner: Prisma.Sql; outer: Prisma.Sql}> = {
  updated: {inner: Prisma.sql`c.updated_at DESC, c.id DESC`, outer: Prisma.sql`p.updated_at DESC, p.id DESC`},
  due: {inner: Prisma.sql`c.due_date ASC NULLS LAST, c.id ASC`, outer: Prisma.sql`p.due_date ASC NULLS LAST, p.id ASC`},
};

/* ------------------------------------------------------------------ where it matched */

export const SNIPPET_BEFORE = 60;
export const SNIPPET_LENGTH = 200;

/**
 * The "matched in" and snippet columns for the page of cards `p` (at most 21 rows, so each lateral runs at most 21
 * times): the title, else the first place the primary term is in (description, newest comment, checklist item,
 * attachment name). Only from the card itself: the card already passed the visitor's access rule.
 */
export function matchSql(parsed: ParsedQuery): {select: Prisma.Sql; join: Prisma.Sql} {
  const term = primaryTerm(parsed);
  if (!term) return {select: Prisma.sql`NULL::text AS matched_in, NULL::text AS snippet, 0 AS snippet_from, 0 AS body_length`, join: Prisma.empty};
  const p = patternOf(term.text);
  if (term.text.length < MIN_BODY_TERM_LENGTH) {
    return {select: Prisma.sql`'title'::text AS matched_in, NULL::text AS snippet, 0 AS snippet_from, 0 AS body_length`, join: Prisma.empty};
  }
  const from = Prisma.sql`greatest(1, strpos(lower(m.body), lower(${term.text})) - ${SNIPPET_BEFORE}::int)`;
  return {
    select: Prisma.sql`CASE WHEN p.title ILIKE ${p} THEN 'title' ELSE m.kind END AS matched_in,
      CASE WHEN p.title ILIKE ${p} THEN NULL ELSE substring(m.body FROM ${from} FOR ${SNIPPET_LENGTH}::int) END AS snippet,
      CASE WHEN p.title ILIKE ${p} THEN 0 ELSE ${from} END AS snippet_from,
      CASE WHEN p.title ILIKE ${p} THEN 0 ELSE char_length(m.body) END AS body_length`,
    join: Prisma.sql`LEFT JOIN LATERAL (
      SELECT s.kind, s.body FROM (
        SELECT 1 AS rank, 'description'::text AS kind, p.description_md AS body WHERE p.description_md ILIKE ${p}
        UNION ALL
        (SELECT 2, 'comment'::text, cm.body_md FROM comments cm
          WHERE cm.workspace_id = p.workspace_id AND cm.card_id = p.id AND cm.body_md ILIKE ${p} ORDER BY cm.id DESC LIMIT 1)
        UNION ALL
        (SELECT 3, 'checklist'::text, ci.text FROM checklists ck JOIN checklist_items ci ON ci.checklist_id = ck.id
          WHERE ck.card_id = p.id AND ci.text ILIKE ${p} ORDER BY ci.id LIMIT 1)
        UNION ALL
        (SELECT 4, 'attachment'::text, a.name FROM attachments a
          WHERE a.card_id = p.id AND a.ready AND a.name ILIKE ${p} ORDER BY a.id LIMIT 1)
      ) s ORDER BY s.rank LIMIT 1
    ) m ON true`,
  };
}

export type MatchedIn = 'title' | 'description' | 'comment' | 'checklist' | 'attachment';
const MATCHED: readonly string[] = ['title', 'description', 'comment', 'checklist', 'attachment'];
export const matchedInOf = (value: string | null): MatchedIn | null => (value && MATCHED.includes(value) ? (value as MatchedIn) : null);

/**
 * A window of Markdown as one short line of plain text: images and link targets dropped, emphasis, code and heading
 * marks removed, spaces collapsed, an ellipsis where it was cut. Rendered as text by the app, never as HTML.
 */
export function snippetText(window: string | null, from: number, total: number): string | null {
  if (!window) return null;
  const plain = window
    .replace(/!\[[^\]]*\]\([^)]*\)?/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)?/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return null;
  const cutStart = from > 1;
  const cutEnd = from - 1 + window.length < total;
  return `${cutStart ? '…' : ''}${plain}${cutEnd ? '…' : ''}`;
}
