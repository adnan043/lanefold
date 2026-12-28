import {describe, expect, it} from 'vitest';

import type {CardT, LaneT} from '../src/app/api';
import {
  cardSpan,
  datesInOrder,
  datesPatch,
  dayAt,
  daysBetween,
  editSpan,
  parseZoom,
  placeSpan,
  scale,
  scheduleOn,
  shiftAnchor,
  shiftDueAt,
  timelineSections,
  weekendOffsets,
  windowFor,
} from '../src/app/boards/views/timeline-logic';

// Timeline view (docs/product/features/timeline-view.md): which cards show and how, the window, the scale, the edits.
const card = (id: number, over: Partial<CardT> = {}): CardT =>
  ({id, laneId: 1, title: `C${id}`, position: String(id).padStart(4, '0'), priority: 'none', dueDate: null, startDate: null, completed: false, ...over}) as CardT;
const lane = (id: number, cards: CardT[]): LaneT => ({id, name: `L${id}`, cards, cardCount: cards.length, loaded: true, hasMore: false}) as LaneT;

describe('spans', () => {
  it('draws a bar from start to due', () => {
    expect(cardSpan(card(1, {startDate: '2027-01-04', dueDate: '2027-01-08'}))).toEqual({start: '2027-01-04', end: '2027-01-08', kind: 'bar'});
    expect(cardSpan(card(1, {startDate: '2027-01-04', dueDate: '2027-01-04'}))).toEqual({start: '2027-01-04', end: '2027-01-04', kind: 'bar'});
  });
  it('marks a card with one date on that day, and never invents a start', () => {
    expect(cardSpan(card(1, {dueDate: '2027-01-08', createdAt: '2026-12-01'}))).toEqual({start: '2027-01-08', end: '2027-01-08', kind: 'due'});
    expect(cardSpan(card(1, {startDate: '2027-01-04'}))).toEqual({start: '2027-01-04', end: '2027-01-04', kind: 'start'});
  });
  it('treats a start after the due date (old data) as a due marker, and bad dates as none', () => {
    expect(cardSpan(card(1, {startDate: '2027-02-01', dueDate: '2027-01-08'}))).toEqual({start: '2027-01-08', end: '2027-01-08', kind: 'due'});
    expect(cardSpan(card(1, {dueDate: '2027-02-30'}))).toBeNull();
    expect(cardSpan(card(1))).toBeNull();
  });
});

describe('sections', () => {
  const lanes = [
    lane(1, [card(2, {position: 'b', dueDate: '2027-01-08'}), card(1, {position: 'a', startDate: '2027-01-02', dueDate: '2027-01-05'}), card(3, {position: 'c'})]),
    lane(2, [card(4, {position: 'a'}), card(5, {position: 'b', dueDate: '2027-01-09', archived: true} as Partial<CardT>)]),
    lane(3, [card(6, {position: 'a', dueDate: '2027-01-10', priority: 'high'})]),
  ];
  it('lists dated cards under their list in board order; undated ones go to the tray with their list name', () => {
    const {sections, unscheduled} = timelineSections(lanes, null);
    expect(sections.map(s => [s.lane.id, s.rows.map(r => r.card.id)])).toEqual([
      [1, [1, 2]],
      [3, [6]],
    ]);
    expect(unscheduled.map(u => [u.card.id, u.laneName])).toEqual([
      [3, 'L1'],
      [4, 'L2'],
    ]);
  });
  it('applies the board filter to both', () => {
    const {sections, unscheduled} = timelineSections(lanes, c => c.priority === 'high');
    expect(sections.map(s => s.rows.map(r => r.card.id))).toEqual([[6]]);
    expect(unscheduled).toEqual([]);
  });
});

describe('window and scale', () => {
  it('counts whole days, across DST', () => {
    expect(daysBetween('2027-03-01', '2027-04-01')).toBe(31);
    expect(daysBetween('2027-01-10', '2027-01-03')).toBe(-7);
  });
  it('starts each zoom on a period edge before the anchor', () => {
    // 2027-01-13 is a Wednesday.
    expect(windowFor('weeks', '2027-01-13', 1)).toEqual({start: '2026-12-28', days: 63});
    expect(windowFor('weeks', '2027-01-13', 0)).toEqual({start: '2026-12-27', days: 63});
    expect(windowFor('months', '2027-01-13', 1)).toEqual({start: '2026-12-01', days: daysBetween('2026-12-01', '2027-07-01')});
    expect(windowFor('quarters', '2027-05-20', 1)).toEqual({start: '2027-01-01', days: daysBetween('2027-01-01', '2028-07-01')});
  });
  it('pages by a few weeks, months or quarters', () => {
    expect(shiftAnchor('weeks', '2027-01-13', 1)).toBe('2027-02-10');
    expect(shiftAnchor('months', '2027-01-13', -1)).toBe('2026-10-13');
    expect(shiftAnchor('quarters', '2027-01-13', 1)).toBe('2027-07-13');
  });
  it('labels months over days, months over weeks, years over months', () => {
    const w = windowFor('weeks', '2027-01-13', 1);
    const s = scale(w, 'weeks', 1);
    expect(s.top[0]).toEqual({iso: '2026-12-28', days: 4});
    expect(s.top[1]).toEqual({iso: '2027-01-01', days: 31});
    expect(s.bottom).toHaveLength(63);
    expect(s.top.reduce((n, t) => n + t.days, 0)).toBe(63);

    const m = windowFor('months', '2027-01-13', 1);
    const ms = scale(m, 'months', 1);
    expect(ms.top.map(t => t.iso)).toEqual(['2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01', '2027-04-01', '2027-05-01', '2027-06-01']);
    expect(ms.bottom[0]).toEqual({iso: '2026-12-01', days: 6}); // Tue 1 Dec to Sun 6 Dec, then whole weeks
    expect(ms.bottom[1]).toEqual({iso: '2026-12-07', days: 7});
    expect(ms.bottom.reduce((n, t) => n + t.days, 0)).toBe(m.days);

    const q = windowFor('quarters', '2027-05-20', 1);
    const qs = scale(q, 'quarters', 1);
    expect(qs.top).toEqual([
      {iso: '2027-01-01', days: 365},
      {iso: '2028-01-01', days: 182},
    ]);
    expect(qs.bottom).toHaveLength(18);
  });
  it('finds the weekend days of the window', () => {
    expect(weekendOffsets({start: '2027-01-01', days: 10})).toEqual([1, 2, 8, 9]); // Fri 1 Jan: Sat 2, Sun 3, Sat 9, Sun 10
  });
  it('places a span in the window, clipped at its edges, and none outside', () => {
    const w = {start: '2027-01-01', days: 31};
    expect(placeSpan({start: '2027-01-05', end: '2027-01-07', kind: 'bar'}, w)).toEqual({offset: 4, length: 3, clipStart: false, clipEnd: false});
    expect(placeSpan({start: '2026-12-20', end: '2027-01-02', kind: 'bar'}, w)).toEqual({offset: 0, length: 2, clipStart: true, clipEnd: false});
    expect(placeSpan({start: '2027-01-30', end: '2027-02-10', kind: 'bar'}, w)).toEqual({offset: 29, length: 2, clipStart: false, clipEnd: true});
    expect(placeSpan({start: '2027-02-01', end: '2027-02-01', kind: 'due'}, w)).toBeNull();
  });
  it('turns a point into a day of the window', () => {
    const w = {start: '2027-01-01', days: 31};
    expect(dayAt(w, 0, 40)).toBe('2027-01-01');
    expect(dayAt(w, 85, 40)).toBe('2027-01-03');
    expect(dayAt(w, -10, 40)).toBe('2027-01-01');
    expect(dayAt(w, 99999, 40)).toBe('2027-01-31');
  });
});

describe('edits', () => {
  const bar = {start: '2027-01-04', end: '2027-01-08', kind: 'bar'} as const;
  it('moves both ends, or one end without crossing the other', () => {
    expect(editSpan(bar, 'move', 3)).toEqual({start: '2027-01-07', end: '2027-01-11', kind: 'bar'});
    expect(editSpan(bar, 'start', 2)).toEqual({start: '2027-01-06', end: '2027-01-08', kind: 'bar'});
    expect(editSpan(bar, 'start', 9)).toEqual({start: '2027-01-08', end: '2027-01-08', kind: 'bar'});
    expect(editSpan(bar, 'end', -9)).toEqual({start: '2027-01-04', end: '2027-01-04', kind: 'bar'});
  });
  it('only moves a one-date marker', () => {
    const due = {start: '2027-01-08', end: '2027-01-08', kind: 'due'} as const;
    expect(editSpan(due, 'move', -1)).toEqual({start: '2027-01-07', end: '2027-01-07', kind: 'due'});
    expect(editSpan(due, 'end', 3)).toEqual(due);
  });
  it('sends only the dates that changed, by the kind of span', () => {
    expect(datesPatch(bar, editSpan(bar, 'move', 1))).toEqual({startDate: '2027-01-05', dueDate: '2027-01-09'});
    expect(datesPatch(bar, editSpan(bar, 'end', 1))).toEqual({dueDate: '2027-01-09'});
    expect(datesPatch(bar, bar)).toEqual({});
    const start = {start: '2027-01-04', end: '2027-01-04', kind: 'start'} as const;
    expect(datesPatch(start, editSpan(start, 'move', 2))).toEqual({startDate: '2027-01-06'});
  });
  it('checks the order against the card the server holds', () => {
    expect(datesInOrder(card(1, {startDate: '2027-02-01', dueDate: '2027-01-08'}), {dueDate: '2027-01-09'})).toBe(false);
    expect(datesInOrder(card(1, {startDate: '2027-01-01'}), {dueDate: '2027-01-09'})).toBe(true);
    expect(datesInOrder(card(1, {dueDate: '2027-01-09'}), {startDate: '2027-01-10'})).toBe(false);
  });
  it('schedules a card from the tray as one day', () => {
    expect(scheduleOn('2027-01-12')).toEqual({startDate: '2027-01-12', dueDate: '2027-01-12'});
  });
  it('keeps a due time on the clock when its day moves', () => {
    const at = new Date(2027, 0, 8, 15, 30).toISOString();
    const moved = new Date(shiftDueAt(at, 3));
    expect([moved.getFullYear(), moved.getMonth(), moved.getDate(), moved.getHours(), moved.getMinutes()]).toEqual([2027, 0, 11, 15, 30]);
  });
  it('reads a stored zoom, defaulting to weeks', () => {
    expect(parseZoom('quarters')).toBe('quarters');
    expect(parseZoom('years')).toBe('weeks');
    expect(parseZoom(null)).toBe('weeks');
  });
});
