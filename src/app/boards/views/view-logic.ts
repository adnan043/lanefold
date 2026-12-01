import {addMonths, monthGrid, parseISODate, toISODate} from '../../../portal/ui/date';
import type {CardT, LaneT} from '../../api';
import {byPosition} from '../../board-state';

/** Pure logic of the Calendar view and the view choice: no React, no network (tests/board-views.test.ts). */

export type BoardView = 'board' | 'calendar' | 'dashboard' | 'workload';
export const BOARD_VIEWS: BoardView[] = ['board', 'calendar', 'dashboard', 'workload'];
export const isBoardView = (value: unknown): value is BoardView => typeof value === 'string' && (BOARD_VIEWS as string[]).includes(value);

export const viewStorageKey = (userId: number | null, boardId: number) => `lanefold.boardView.${userId ?? 0}.${boardId}`;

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
