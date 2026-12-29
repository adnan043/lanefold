import {describe, expect, it} from 'vitest';

import type {CardT, LaneT} from '../src/app/api';
import {
  agendaDays, DEFAULT_SORT, dropChangesDue, dueBeforeStart, fieldSortValue, formatSort, groupByDue, isBoardView, lanesToLoad, loadedCards, monthWeeks, nextSort,
  parseSort, type Row, shiftMonth, sortRows, TABLE_MAX_CARDS, tableLimitReached, tableRows, tableSortKey, unselected, viewStorageKey, weekdayOrder,
} from '../src/app/boards/views/view-logic';

const card = (id: number, over: Partial<CardT> = {}): CardT => ({
  id, laneId: 1, title: `Card ${id}`, position: `a${id}`, priority: 'none', dueDate: null, completed: false,
  checklistTotal: 0, checklistDone: 0, commentCount: 0, attachmentCount: 0, archived: false, ...over,
});
const lane = (id: number, cards: CardT[], position = `a${id}`): LaneT => ({
  id, name: `Lane ${id}`, position, colorHex: null, wipLimit: null, cardCount: cards.length, collapsed: false, archived: false, rev: '', cards, loaded: true, hasMore: false,
});

describe('calendar grid', () => {
  it('starts on Monday by default and pads with neighbours', () => {
    const weeks = monthWeeks({year: 2026, month: 11}); // 1 Nov 2026 is a Sunday
    expect(weeks[0]![0]).toBe('2026-10-26');
    expect(weeks[0]![6]).toBe('2026-11-01');
    expect(weeks.every(w => w.length === 7)).toBe(true);
    expect(weeks.flat()).toContain('2026-11-30');
  });
  it('starts on Sunday when asked', () => {
    expect(monthWeeks({year: 2026, month: 11}, 0)[0]![0]).toBe('2026-11-01');
  });
  it('handles February of a leap year', () => {
    const days = monthWeeks({year: 2028, month: 2}).flat();
    expect(days).toContain('2028-02-29');
    expect(days.filter(d => d.startsWith('2028-02'))).toHaveLength(29);
  });
  it('shifts months across years', () => {
    expect(shiftMonth({year: 2026, month: 12}, 1)).toEqual({year: 2027, month: 1});
    expect(shiftMonth({year: 2026, month: 1}, -1)).toEqual({year: 2025, month: 12});
  });
  it('orders weekdays from the first day', () => {
    expect(weekdayOrder(1)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(weekdayOrder(6)).toEqual([6, 0, 1, 2, 3, 4, 5]);
  });
  it('groups cards by due date, keeps undated apart, skips archived', () => {
    const lanes = [lane(1, [card(1, {dueDate: '2026-11-05'}), card(2), card(3, {dueDate: '2026-11-05', archived: true})]), lane(2, [card(4, {dueDate: '2026-11-05'}), card(5, {dueDate: 'nope'})])];
    const {byDay, undated} = groupByDue(lanes);
    expect(byDay.get('2026-11-05')!.map(c => c.id)).toEqual([1, 4]);
    expect(undated.map(c => c.id)).toEqual([2, 5]);
    expect(agendaDays(byDay, {year: 2026, month: 11}).map(d => d.date)).toEqual(['2026-11-05']);
    expect(agendaDays(byDay, {year: 2026, month: 12})).toEqual([]);
  });
  it('a drop on the same day changes nothing', () => {
    expect(dropChangesDue({dueDate: '2026-11-05'}, '2026-11-05')).toBe(false);
    expect(dropChangesDue({dueDate: null}, '2026-11-05')).toBe(true);
  });
  it('a due day before the start day is refused (the server rule); the start day itself, no start or no due is fine', () => {
    expect(dueBeforeStart({startDate: '2026-11-10'}, '2026-11-09')).toBe(true);
    expect(dueBeforeStart({startDate: '2026-11-10'}, '2026-11-10')).toBe(false);
    expect(dueBeforeStart({startDate: '2026-11-10'}, '2026-12-01')).toBe(false);
    expect(dueBeforeStart({startDate: null}, '2026-11-09')).toBe(false);
    expect(dueBeforeStart({}, '2026-11-09')).toBe(false);
    expect(dueBeforeStart({startDate: '2026-11-10'}, null)).toBe(false);
    // Across a year: ISO days compare as dates.
    expect(dueBeforeStart({startDate: '2027-01-02'}, '2026-12-31')).toBe(true);
  });
});

describe('view choice', () => {
  it('validates and keys per user and board', () => {
    expect(isBoardView('table')).toBe(true);
    expect(isBoardView('gantt')).toBe(false);
    expect(viewStorageKey(7, 3)).not.toBe(viewStorageKey(8, 3));
  });
});

describe('table rows', () => {
  const lanes = [lane(1, [card(2, {position: 'b'}), card(1, {position: 'a'}), card(3, {position: 'c', archived: true})]), lane(2, [card(4, {laneId: 2})])];

  it('lists open cards in board order (lane, then position), archived ones never', () => {
    const {rows, capped} = tableRows(lanes);
    expect(rows.map(r => r.card.id)).toEqual([1, 2, 4]);
    expect(rows.map(r => r.laneName)).toEqual(['Lane 1', 'Lane 1', 'Lane 2']);
    expect(capped).toBe(false);
  });

  it('keeps only what the filter lets through', () => {
    expect(tableRows(lanes, c => c.id !== 2).rows.map(r => r.card.id)).toEqual([1, 4]);
  });

  it('holds at most the cap, the first cards in board order', () => {
    const many = [lane(1, Array.from({length: 12}, (_, i) => card(i + 1, {position: `a${String(i).padStart(3, '0')}`})))];
    const {rows, capped} = tableRows(many, null, 10);
    expect(rows).toHaveLength(10);
    expect(rows[9]!.card.id).toBe(10);
    expect(capped).toBe(true);
    expect(tableRows(many, null, 12).capped).toBe(false);
    expect(TABLE_MAX_CARDS).toBe(1000);
  });
});

describe('table loading', () => {
  const more = (id: number, n: number, over: Partial<LaneT> = {}): LaneT => ({...lane(id, Array.from({length: n}, (_, i) => card(id * 100 + i))), hasMore: true, ...over});

  it('asks each loaded lane with more cards for its next page, once per length', () => {
    const lanes = [more(1, 30), lane(2, [card(9)]), more(3, 30, {loaded: false})];
    expect(lanesToLoad(lanes, new Set())).toEqual([1]);
    expect(lanesToLoad(lanes, new Set(['1:30']))).toEqual([]);
    // The lane grew (its page arrived): its next page is asked.
    expect(lanesToLoad([more(1, 60)], new Set(['1:30']))).toEqual([1]);
  });

  it('stops at the cap, and says the cap was reached only while cards remain', () => {
    expect(lanesToLoad([more(1, 30)], new Set(), 30)).toEqual([]);
    expect(tableLimitReached([more(1, 30)], 30)).toBe(true);
    expect(tableLimitReached([lane(1, [card(1), card(2)])], 2)).toBe(false);
    expect(loadedCards([lane(1, [card(1), card(2, {archived: true})])])).toBe(1);
  });
});

describe('table sort', () => {
  const row = (c: CardT, laneIndex = 0): Row => ({card: c, laneId: laneIndex + 1, laneName: `Lane ${laneIndex + 1}`, laneIndex});
  const ids = (rows: Row[]) => rows.map(r => r.card.id);
  const rows = [
    row(card(1, {position: 'a', title: 'beta', dueDate: '2026-12-01', priority: 'high', labels: [{id: 1, name: 'Zed', colorHex: '#000000'}], commentCount: 2, checklistTotal: 4, checklistDone: 1, number: 3})),
    row(card(2, {position: 'b', title: 'Alpha', dueDate: null, priority: 'none', commentCount: 0, number: null})),
    row(card(3, {position: 'a', title: 'card 10', dueDate: '2026-11-01', priority: 'urgent', labels: [{id: 2, name: 'Ant', colorHex: '#000000'}], members: [{id: 5, name: 'Bo'}], startDate: '2026-10-01', commentCount: 5, checklistTotal: 2, checklistDone: 2, number: 1}), 1),
    row(card(4, {position: 'b', title: 'card 9', dueDate: '2026-12-01', priority: 'low', members: [{id: 6, name: 'Al'}], number: 2}), 1),
  ];

  it('defaults to board order (list, then position)', () => {
    expect(DEFAULT_SORT).toEqual({key: 'lane', dir: 'asc'});
    expect(ids(sortRows([...rows].reverse(), DEFAULT_SORT))).toEqual([1, 2, 3, 4]);
    expect(ids(sortRows(rows, {key: 'lane', dir: 'desc'}))).toEqual([3, 4, 1, 2]);
  });

  it('puts empty values last in BOTH directions, ties in board order', () => {
    expect(ids(sortRows(rows, {key: 'due', dir: 'asc'}))).toEqual([3, 1, 4, 2]);
    expect(ids(sortRows(rows, {key: 'due', dir: 'desc'}))).toEqual([1, 4, 3, 2]);
    expect(ids(sortRows(rows, {key: 'priority', dir: 'asc'}))).toEqual([4, 1, 3, 2]);
    expect(ids(sortRows(rows, {key: 'priority', dir: 'desc'}))).toEqual([3, 1, 4, 2]);
    expect(ids(sortRows(rows, {key: 'start', dir: 'desc'}))).toEqual([3, 1, 2, 4]);
    expect(ids(sortRows(rows, {key: 'number', dir: 'desc'}))).toEqual([1, 4, 3, 2]);
  });

  it('sorts titles naturally and without case', () => {
    expect(ids(sortRows(rows, {key: 'title', dir: 'asc'}))).toEqual([2, 1, 4, 3]);
  });

  it('sorts labels and assignees by their first name', () => {
    expect(ids(sortRows(rows, {key: 'labels', dir: 'asc'}))).toEqual([3, 1, 2, 4]);
    expect(ids(sortRows(rows, {key: 'members', dir: 'asc'}))).toEqual([4, 3, 1, 2]);
  });

  it('sorts the checklist by share done (none last) and comments by count', () => {
    expect(ids(sortRows(rows, {key: 'checklist', dir: 'desc'}))).toEqual([3, 1, 2, 4]);
    expect(ids(sortRows(rows, {key: 'comments', dir: 'desc'}))).toEqual([3, 1, 2, 4]);
  });

  // Voting (docs/product/features/card-voting.md): most voted first when descending; a card with no count reads as 0.
  it('sorts by votes, and a stored votes sort is kept', () => {
    const voted = [row(card(1, {voteCount: 2})), row(card(2)), row(card(3, {voteCount: 5}), 1), row(card(4, {voteCount: 0}), 1)];
    expect(ids(sortRows(voted, {key: 'votes', dir: 'desc'}))).toEqual([3, 1, 2, 4]);
    expect(ids(sortRows(voted, {key: 'votes', dir: 'asc'}))).toEqual([2, 4, 1, 3]);
    expect(parseSort('votes:desc')).toEqual({key: 'votes', dir: 'desc'});
  });

  it('sorts a custom field through its value (no value last), dropdowns in option order', () => {
    const field = {type: 'dropdown', options: [{id: 7}, {id: 8}]};
    const value: Record<number, number> = {1: 8, 3: 7};
    const read = (cardId: number) => fieldSortValue(field, value[cardId]);
    expect(ids(sortRows(rows, {key: 'field:5', dir: 'asc'}, 'en', read))).toEqual([3, 1, 2, 4]);
    expect(ids(sortRows(rows, {key: 'field:5', dir: 'desc'}, 'en', read))).toEqual([1, 3, 2, 4]);
    expect(fieldSortValue({type: 'number'}, 4)).toBe(4);
    expect(fieldSortValue({type: 'checkbox'}, false)).toBe(0);
    expect(fieldSortValue({type: 'text'}, '')).toBeUndefined();
    expect(fieldSortValue({type: 'dropdown', options: []}, 9)).toBeUndefined();
    expect(fieldSortValue({type: 'date'}, '2026-01-02')).toBe('2026-01-02');
  });

  it('flips on the same column, starts ascending on a new one', () => {
    expect(nextSort({key: 'due', dir: 'asc'}, 'due')).toEqual({key: 'due', dir: 'desc'});
    expect(nextSort({key: 'due', dir: 'desc'}, 'title')).toEqual({key: 'title', dir: 'asc'});
  });

  it('remembers the sort per person per board, and refuses anything else', () => {
    expect(tableSortKey(7, 3)).not.toBe(tableSortKey(8, 3));
    expect(tableSortKey(7, 3)).not.toBe(viewStorageKey(7, 3));
    for (const sort of [{key: 'due', dir: 'desc'}, {key: 'field:12', dir: 'asc'}] as const) expect(parseSort(formatSort(sort))).toEqual(sort);
    for (const raw of [null, '', 'due', 'nope:asc', 'due:up', 'field:x:asc', '__proto__:asc', 'field:12345678901:asc']) expect(parseSort(raw)).toEqual(DEFAULT_SORT);
  });

  it('"select all shown" adds the shown saved cards not yet ticked, in table order', () => {
    const shown = [row(card(3)), row(card(-1)), row(card(1)), row(card(2))];
    expect(unselected(shown, id => id === 1)).toEqual([3, 2]);
  });
});
