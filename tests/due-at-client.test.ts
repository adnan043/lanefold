import {afterEach, describe, expect, it, vi} from 'vitest';

import type {CardT, LaneT} from '../src/app/api';
import {matchesFilter} from '../src/app/boards/filter-logic';
import {dashboardStats} from '../src/app/boards/views/dashboard-logic';
import {isOverdue} from '../src/app/due';
import {shownGroup} from '../src/app/my-day/queries';

const card = (over: Partial<CardT> = {}): CardT =>
  ({id: 1, laneId: 1, title: 'C', position: 'a', priority: 'none', dueDate: null, completed: false, checklistTotal: 0, checklistDone: 0, commentCount: 0, attachmentCount: 0, archived: false, ...over}) as CardT;
const lane = (cards: CardT[]): LaneT => ({id: 1, name: 'L', position: 'a', colorHex: null, wipLimit: null, cardCount: cards.length, collapsed: false, archived: false, rev: '', cards, loaded: true, hasMore: false});

// FE-2: every place that says "overdue" reads the due instant (`dueAt`) when the card has one.
describe('dueAt on board faces, the Overdue filter, the dashboard and My Day', () => {
  afterEach(() => vi.useRealTimers());

  const due = {dueDate: '2026-12-01', dueAt: '2026-12-01T09:00:00Z'};

  it('a card due at 9:00 today is overdue at 9:01, not at 8:59', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T08:59:00Z'));
    expect(isOverdue(card(due))).toBe(false);
    expect(matchesFilter(card(due), {dues: ['overdue']}, new Date())).toBe(false);
    vi.setSystemTime(new Date('2026-12-01T09:01:00Z'));
    expect(isOverdue(card(due))).toBe(true);
    expect(matchesFilter(card(due), {dues: ['overdue']}, new Date())).toBe(true);
    expect(isOverdue(card({...due, completed: true}))).toBe(false);
  });

  it('the dashboard counts it overdue only once its time passed', () => {
    const lanes = [lane([card(due)])];
    expect(dashboardStats(lanes, new Date('2026-12-01T08:59:00Z')).overdue).toBe(0);
    expect(dashboardStats(lanes, new Date('2026-12-01T09:01:00Z')).overdue).toBe(1);
    // date-only cards keep the calendar rule (local noon: the viewer's day is 2026-12-01 in any time zone)
    expect(dashboardStats([lane([card({dueDate: '2026-11-30'})])], new Date(2026, 11, 1, 12)).overdue).toBe(1);
  });

  it('My Day moves an open card to Overdue when its time passes, and back to Today on clock skew', () => {
    const day = {group: 'today' as const, completed: false, ...due};
    expect(shownGroup(day, '2026-12-01', new Date('2026-12-01T08:00:00Z'))).toBe('today');
    expect(shownGroup(day, '2026-12-01', new Date('2026-12-01T09:30:00Z'))).toBe('overdue');
    expect(shownGroup({...day, completed: true}, '2026-12-01', new Date('2026-12-01T09:30:00Z'))).toBe('today');
    expect(shownGroup({...day, group: 'overdue'}, '2026-12-01', new Date('2026-12-01T08:00:00Z'))).toBe('today');
    expect(shownGroup({group: 'next7', completed: false, dueDate: '2026-12-03'}, '2026-12-01')).toBe('next7');
  });
});
