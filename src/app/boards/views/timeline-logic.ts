import {addDays, addMonths, parseISODate, startOfWeek, toISODate, weekday} from '../../../portal/ui/date';
import type {CardT, LaneT} from '../../api';
import {byPosition} from '../../board-state';

/**
 * Pure rules of the Timeline view (docs/product/features/timeline-view.md): no React, no network (tests/timeline.test.ts).
 * Dates are ISO `YYYY-MM-DD` and compared as UTC days, so a time zone or daylight saving never shifts a bar.
 */

export const ZOOMS = ['weeks', 'months', 'quarters'] as const;
export type Zoom = (typeof ZOOMS)[number];
export const isZoom = (value: unknown): value is Zoom => typeof value === 'string' && (ZOOMS as readonly string[]).includes(value);
/** A stored zoom, checked: anything else is weeks. */
export const parseZoom = (raw: string | null): Zoom => (isZoom(raw) ? raw : 'weeks');
export const zoomStorageKey = (userId: number | null, boardId: number) => `lanefold.timelineZoom.${userId ?? 0}.${boardId}`;

/** Width of one day, in CSS pixels, at each zoom. */
export const DAY_PX: Record<Zoom, number> = {weeks: 40, months: 14, quarters: 5};

/** Whole days from `a` to `b` (negative when `b` is earlier). */
export function daysBetween(a: string, b: string): number {
  const pa = parseISODate(a);
  const pb = parseISODate(b);
  if (!pa || !pb) throw new RangeError(`Not an ISO date: ${a} / ${b}`);
  return Math.round((Date.UTC(pb.year, pb.month - 1, pb.day) - Date.UTC(pa.year, pa.month - 1, pa.day)) / 86_400_000);
}

const dayOf = (value: unknown): string | null => (typeof value === 'string' && parseISODate(value.slice(0, 10)) ? value.slice(0, 10) : null);
const firstOfMonth = (iso: string) => `${iso.slice(0, 8)}01`;

/* ---------- what a card shows ---------- */

/**
 * `bar`: start to due. `due` / `start`: the card has only that date, a one-day marker on it (no start is ever made up
 * from the creation day). A start after the due date (old data the server now refuses) shows as a due marker.
 */
export type Span = {start: string; end: string; kind: 'bar' | 'due' | 'start'};

export function cardSpan(card: Pick<CardT, 'startDate' | 'dueDate'>): Span | null {
  const start = dayOf(card.startDate);
  const due = dayOf(card.dueDate);
  if (start && due && start <= due) return {start, end: due, kind: 'bar'};
  if (due) return {start: due, end: due, kind: 'due'};
  if (start) return {start, end: start, kind: 'start'};
  return null;
}

export type TimelineRow = {card: CardT; span: Span};
export type TimelineSection = {lane: LaneT; rows: TimelineRow[]};

/**
 * Dated cards under their list, in board order (lists with none are left out), and the open cards with no date for
 * the tray, with their list's name. Archived cards never show; `match` is the board filter.
 */
export function timelineSections(lanes: LaneT[], match: ((card: CardT) => boolean) | null): {sections: TimelineSection[]; unscheduled: {card: CardT; laneName: string}[]} {
  const sections: TimelineSection[] = [];
  const unscheduled: {card: CardT; laneName: string}[] = [];
  for (const lane of lanes) {
    const rows: TimelineRow[] = [];
    for (const card of [...lane.cards].sort(byPosition)) {
      if (card.archived || (match && !match(card))) continue;
      const span = cardSpan(card);
      if (span) rows.push({card, span});
      else unscheduled.push({card, laneName: lane.name});
    }
    if (rows.length) sections.push({lane, rows});
  }
  return {sections, unscheduled};
}

/* ---------- the window and its scale ---------- */

/** The days on screen: `days` days from `start`. */
export type Window = {start: string; days: number};

/** Weeks: 9 weeks from two weeks before the anchor's week. Months: 7 months from the month before. Quarters: 18 months from the quarter before. */
export function windowFor(zoom: Zoom, anchor: string, firstDay: number): Window {
  if (zoom === 'weeks') return {start: addDays(startOfWeek(anchor, firstDay), -14), days: 63};
  if (zoom === 'months') {
    const start = addMonths(firstOfMonth(anchor), -1);
    return {start, days: daysBetween(start, addMonths(start, 7))};
  }
  const month = Number(anchor.slice(5, 7));
  const quarter = toISODate(Number(anchor.slice(0, 4)), month - ((month - 1) % 3), 1);
  const start = addMonths(quarter, -3);
  return {start, days: daysBetween(start, addMonths(start, 18))};
}

/** Previous / next page: 4 weeks, 3 months or 6 months. */
export function shiftAnchor(zoom: Zoom, anchor: string, dir: 1 | -1): string {
  if (zoom === 'weeks') return addDays(anchor, 28 * dir);
  return addMonths(anchor, (zoom === 'months' ? 3 : 6) * dir);
}

/** A stretch of the scale: it starts on `iso` and covers `days` days of the window. */
export type Tick = {iso: string; days: number};

/** Cut the window into stretches, each starting where `next(iso)` says the following one starts. */
function stretches(win: Window, first: string, next: (iso: string) => string): Tick[] {
  const end = addDays(win.start, win.days);
  const out: Tick[] = [];
  let from = win.start;
  let edge = next(first);
  while (from < end) {
    const to = edge < end ? edge : end;
    out.push({iso: from, days: daysBetween(from, to)});
    from = to;
    edge = next(edge);
  }
  return out;
}

/** Two rows of labels: months over days (weeks), months over weeks (months), years over months (quarters). */
export function scale(win: Window, zoom: Zoom, firstDay: number): {top: Tick[]; bottom: Tick[]} {
  const nextMonth = (iso: string) => addMonths(firstOfMonth(iso), 1);
  const nextYear = (iso: string) => `${Number(iso.slice(0, 4)) + 1}-01-01`;
  if (zoom === 'weeks') return {top: stretches(win, win.start, nextMonth), bottom: stretches(win, win.start, iso => addDays(iso, 1))};
  if (zoom === 'months') return {top: stretches(win, win.start, nextMonth), bottom: stretches(win, win.start, iso => addDays(startOfWeek(iso, firstDay), 7))};
  return {top: stretches(win, win.start, nextYear), bottom: stretches(win, win.start, nextMonth)};
}

/** Saturdays and Sundays, as day offsets in the window (shaded in the weeks and months zooms). */
export function weekendOffsets(win: Window): number[] {
  const out: number[] = [];
  const first = weekday(win.start);
  for (let i = 0; i < win.days; i++) {
    const wd = (first + i) % 7;
    if (wd === 0 || wd === 6) out.push(i);
  }
  return out;
}

/** Where a span sits, in days from the window's start; cut at the window's edges (`clip*` says so); null outside. */
export function placeSpan(span: Span, win: Window): {offset: number; length: number; clipStart: boolean; clipEnd: boolean} | null {
  const from = daysBetween(win.start, span.start);
  const to = daysBetween(win.start, span.end);
  if (to < 0 || from >= win.days) return null;
  const offset = Math.max(0, from);
  const last = Math.min(win.days - 1, to);
  return {offset, length: last - offset + 1, clipStart: from < 0, clipEnd: to > win.days - 1};
}

/** The day under a point `px` pixels from the window's start edge (kept inside the window). */
export function dayAt(win: Window, px: number, dayPx: number): string {
  return addDays(win.start, Math.min(win.days - 1, Math.max(0, Math.floor(px / dayPx))));
}

/* ---------- edits ---------- */

/** Drag the whole bar, or one of its ends. */
export type Edit = 'move' | 'start' | 'end';

/** The span after an edit of `delta` days. An end never crosses the other; a one-date marker only moves. */
export function editSpan(span: Span, edit: Edit, delta: number): Span {
  if (edit === 'move') return {...span, start: addDays(span.start, delta), end: addDays(span.end, delta)};
  if (span.kind !== 'bar') return span;
  if (edit === 'start') {
    const start = addDays(span.start, delta);
    return {...span, start: start > span.end ? span.end : start};
  }
  const end = addDays(span.end, delta);
  return {...span, end: end < span.start ? span.start : end};
}

export type DatesPatch = {startDate?: string; dueDate?: string};

/** The dates an edit changes: a bar's start and due, a due marker's due, a start marker's start. */
export function datesPatch(before: Span, after: Span): DatesPatch {
  const out: DatesPatch = {};
  if (before.kind !== 'due' && after.start !== before.start) out.startDate = after.start;
  if (before.kind !== 'start' && after.end !== before.end) out.dueDate = after.end;
  return out;
}

/** The server's rule (PATCH /cards/:id/details): the start never after the due day, counting the dates kept. */
export function datesInOrder(card: Pick<CardT, 'startDate' | 'dueDate'>, patch: DatesPatch): boolean {
  const start = patch.startDate ?? dayOf(card.startDate);
  const due = patch.dueDate ?? dayOf(card.dueDate);
  return !(start && due && start > due);
}

/** A card dropped from the tray on a day: it starts and is due that day. */
export const scheduleOn = (day: string): Required<DatesPatch> => ({startDate: day, dueDate: day});

/** A due time moved with its day keeps its place on the person's clock (local days, so daylight saving never shifts it). */
export function shiftDueAt(dueAt: string, days: number): string {
  const at = new Date(dueAt);
  at.setDate(at.getDate() + days);
  return at.toISOString();
}
