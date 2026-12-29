import {addMonths, monthGrid, parseISODate, toISODate} from '../../../portal/ui/date';
import type {CardT, LaneT} from '../../api';
import {byPosition} from '../../board-state';
import {shortUrl} from '../../../lib/field-values';

/** Pure logic of the Table and Calendar views and the view choice (the Timeline's own: timeline-logic.ts): no React, no network (tests/board-views.test.ts). */

export type BoardView = 'board' | 'table' | 'calendar' | 'timeline' | 'dashboard' | 'workload';
export const BOARD_VIEWS: BoardView[] = ['board', 'table', 'calendar', 'timeline', 'dashboard', 'workload'];
export const isBoardView = (value: unknown): value is BoardView => typeof value === 'string' && (BOARD_VIEWS as string[]).includes(value);

export const viewStorageKey = (userId: number | null, boardId: number) => `lanefold.boardView.${userId ?? 0}.${boardId}`;

/* ---------- table (docs/product/features/table-view.md) ---------- */

/** The table shows at most this many cards (the first ones in board order); loading stops there too. */
export const TABLE_MAX_CARDS = 1000;

export type Row = {card: CardT; laneId: number; laneName: string; laneIndex: number};
export type SortDir = 'asc' | 'desc';
export const SORT_KEYS = ['number', 'title', 'lane', 'due', 'start', 'labels', 'members', 'priority', 'checklist', 'comments'] as const;
/** A column of the card, or a custom field's column (`field:<id>`). */
export type SortKey = (typeof SORT_KEYS)[number] | `field:${number}`;
export type Sort = {key: SortKey; dir: SortDir};
export const DEFAULT_SORT: Sort = {key: 'lane', dir: 'asc'};

export const tableSortKey = (userId: number | null, boardId: number) => `lanefold.tableSort.${userId ?? 0}.${boardId}`;

/** A stored sort, checked: anything else (old, edited, a removed column) is the default. */
export function parseSort(raw: string | null): Sort {
  if (!raw) return DEFAULT_SORT;
  const m = /^((?:[a-z]+)|field:\d{1,10}):(asc|desc)$/.exec(raw);
  if (!m) return DEFAULT_SORT;
  const key = m[1]!;
  if (!(SORT_KEYS as readonly string[]).includes(key) && !key.startsWith('field:')) return DEFAULT_SORT;
  return {key: key as SortKey, dir: m[2] as SortDir};
}
export const formatSort = (sort: Sort) => `${sort.key}:${sort.dir}`;

/**
 * One row per open card of the given lanes, in board order (lane order, then card order), keeping only the cards
 * `match` lets through; at most `max` rows (`capped` says some were left out).
 */
export function tableRows(lanes: LaneT[], match?: ((card: CardT) => boolean) | null, max = TABLE_MAX_CARDS): {rows: Row[]; capped: boolean} {
  const rows: Row[] = [];
  for (let laneIndex = 0; laneIndex < lanes.length; laneIndex++) {
    const lane = lanes[laneIndex]!;
    for (const card of [...lane.cards].sort(byPosition)) {
      if (card.archived || (match && !match(card))) continue;
      if (rows.length >= max) return {rows, capped: true};
      rows.push({card, laneId: lane.id, laneName: lane.name, laneIndex});
    }
  }
  return {rows, capped: false};
}

/** Loaded open cards across the lanes (the loading cap counts these, filter or not). */
export const loadedCards = (lanes: LaneT[]) => lanes.reduce((n, lane) => n + lane.cards.filter(c => !c.archived).length, 0);

/**
 * The lanes whose next page the table should ask for: loaded, with more to come, and not yet asked at this length
 * (`asked` holds `<laneId>:<cards loaded>`, so a page that failed is not asked again on every board update).
 * None once `TABLE_MAX_CARDS` cards are loaded.
 */
export function lanesToLoad(lanes: LaneT[], asked: ReadonlySet<string>, max = TABLE_MAX_CARDS): number[] {
  if (loadedCards(lanes) >= max) return [];
  return lanes.filter(lane => lane.loaded && lane.hasMore && !asked.has(`${lane.id}:${lane.cards.length}`)).map(lane => lane.id);
}

/** More cards exist than the table holds: the cap was reached while some lane still has cards to load. */
export const tableLimitReached = (lanes: LaneT[], max = TABLE_MAX_CARDS) => loadedCards(lanes) >= max && lanes.some(lane => !lane.loaded || lane.hasMore);

export const PRIORITY_RANK: Record<string, number> = {none: 0, low: 1, medium: 2, high: 3, urgent: 4};

/** A person field's value: a name only; `former` = can no longer see the board (no name). */
export type FieldPersonValue = {id: number; name: string; former: boolean};
/** Any custom field value as the server sends it (src/server/field-shapes.ts valueMap). */
export type AnyFieldValue = string | number | boolean | number[] | FieldPersonValue;

/**
 * A custom field value as something to sort on (undefined: no value, sorts last). Dropdowns sort in option order, a
 * multi-select by its first option in that order; a link by how it reads (host and path), a person by name (a former
 * member last).
 */
export function fieldSortValue(field: {type: string; options?: {id: number}[]}, value: AnyFieldValue | null | undefined): string | number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  switch (field.type) {
    case 'number':
      return typeof value === 'number' ? value : undefined;
    case 'checkbox':
      return value === true ? 1 : value === false ? 0 : undefined;
    case 'dropdown': {
      const at = field.options?.findIndex(o => o.id === value) ?? -1;
      return at >= 0 ? at : undefined;
    }
    case 'multi': {
      if (!Array.isArray(value)) return undefined;
      const at = value.map(id => field.options?.findIndex(o => o.id === id) ?? -1).filter(i => i >= 0);
      return at.length ? Math.min(...at) : undefined;
    }
    case 'url':
      return typeof value === 'string' ? shortUrl(value, 2048) : undefined;
    case 'person':
      return typeof value === 'object' && !Array.isArray(value) && !value.former && value.name ? value.name : undefined;
    case 'date':
    case 'text':
      return typeof value === 'string' ? value : undefined;
    default:
      return undefined;
  }
}

/**
 * Stable sort: the column, then board order. Empty values (no due date, no labels, no priority, no field value) go
 * LAST in both directions, so a descending sort never buries the filled rows under the empty ones. Labels and
 * assignees sort by their first name. `fieldValue` reads a custom field's sortable value for a card.
 */
export function sortRows(rows: Row[], sort: Sort, locale = 'en', fieldValue?: (cardId: number, fieldId: number) => string | number | undefined): Row[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  const collator = new Intl.Collator(locale, {numeric: true, sensitivity: 'base'});
  const board = (a: Row, b: Row) => a.laneIndex - b.laneIndex || byPosition(a.card, b.card);
  const fieldId = sort.key.startsWith('field:') ? Number(sort.key.slice(6)) : null;
  const value = (r: Row): string | number | undefined => {
    const c = r.card;
    switch (sort.key) {
      case 'number':
        return c.number ?? undefined;
      case 'title':
        return c.title;
      case 'lane':
        return r.laneIndex;
      case 'due':
        return c.dueDate || undefined;
      case 'start':
        return c.startDate || undefined;
      case 'labels':
        return c.labels?.[0]?.name || undefined;
      case 'members':
        return c.members?.[0]?.name || undefined;
      case 'priority':
        return PRIORITY_RANK[c.priority] || undefined;
      case 'checklist':
        return c.checklistTotal > 0 ? c.checklistDone / c.checklistTotal : undefined;
      case 'comments':
        return c.commentCount;
      default:
        return fieldId !== null && fieldValue ? fieldValue(c.id, fieldId) : undefined;
    }
  };
  const keyed = rows.map(row => ({row, v: value(row)}));
  keyed.sort((a, b) => {
    const ea = a.v === undefined;
    const eb = b.v === undefined;
    if (ea !== eb) return ea ? 1 : -1;
    let cmp = 0;
    if (!ea) cmp = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : collator.compare(String(a.v), String(b.v));
    return sign * cmp || board(a.row, b.row) || a.row.card.id - b.row.card.id;
  });
  return keyed.map(k => k.row);
}

/** Clicking a column: the same one flips direction, a new one starts ascending. */
export const nextSort = (current: Sort, key: SortKey): Sort => (current.key === key ? {key, dir: current.dir === 'asc' ? 'desc' : 'asc'} : {key, dir: 'asc'});

/** "Select all shown": the shown ids not yet ticked, in table order (the selection adds them up to its cap). */
export const unselected = (rows: Row[], isSelected: (id: number) => boolean) => rows.map(r => r.card.id).filter(id => id > 0 && !isSelected(id));

/* ---------- calendar ---------- */

export type YearMonth = {year: number; month: number};

export const monthOf = (iso: string): YearMonth => {
  const p = parseISODate(iso);
  if (!p) throw new RangeError(`Not an ISO date: ${iso}`);
  return {year: p.year, month: p.month};
};

export const shiftMonth = (ym: YearMonth, delta: number): YearMonth => monthOf(addMonths(toISODate(ym.year, ym.month, 1), delta));

/** The month's weeks as rows of 7 ISO dates starting on `firstDay` (0 Sunday … 6 Saturday; Monday = 1), padded with the neighbours. */
export function monthWeeks(ym: YearMonth, firstDay = 1): string[][] {
  return monthGrid(ym.year, ym.month, ((Math.trunc(firstDay) % 7) + 7) % 7);
}

export const isInMonth = (iso: string, ym: YearMonth) => {
  const m = monthOf(iso);
  return m.year === ym.year && m.month === ym.month;
};

/** Cards by due date (board order inside a day), and the ones without a (valid) due date. Archived cards never show. */
export function groupByDue(lanes: LaneT[]): {byDay: Map<string, CardT[]>; undated: CardT[]} {
  const byDay = new Map<string, CardT[]>();
  const undated: CardT[] = [];
  lanes.forEach(lane => {
    for (const card of [...lane.cards].sort(byPosition)) {
      if (card.archived) continue;
      if (card.dueDate && parseISODate(card.dueDate)) {
        const list = byDay.get(card.dueDate);
        if (list) list.push(card);
        else byDay.set(card.dueDate, [card]);
      } else undated.push(card);
    }
  });
  return {byDay, undated};
}

/** The days of the month (not the padding) that hold cards, for the phone's agenda list. */
export function agendaDays(byDay: Map<string, CardT[]>, ym: YearMonth): {date: string; cards: CardT[]}[] {
  return [...byDay.entries()]
    .filter(([date]) => isInMonth(date, ym))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, cards]) => ({date, cards}));
}

/** Weekday indexes in display order, from `firstDay` (for the header row). */
export const weekdayOrder = (firstDay = 1): number[] => Array.from({length: 7}, (_, i) => (((Math.trunc(firstDay) % 7) + 7) % 7 + i) % 7);

/** A drop on `date` changes the due date only when it differs. */
export const dropChangesDue = (card: Pick<CardT, 'dueDate'>, date: string) => card.dueDate !== date;

/**
 * The server's rule (PATCH /cards/:id, the card panel): a due day never before the start day. The calendar and the
 * timeline refuse such an edit with a message instead of sending it (YYYY-MM-DD strings compare as dates).
 */
export const dueBeforeStart = (card: Pick<CardT, 'startDate'>, due: string | null) => !!(due && card.startDate && due < card.startDate);
