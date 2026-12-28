import {describe, expect, it} from 'vitest';

import type {CardT, LaneT} from '../src/app/api';
import {barPct, dashboardStats, donePercent} from '../src/app/boards/views/dashboard-logic';
import {isBoardView} from '../src/app/boards/views/view-logic';

const card = (id: number, over: Partial<CardT> = {}): CardT =>
  ({id, laneId: 1, title: `C${id}`, position: `a${id}`, priority: 'none', dueDate: null, completed: false, checklistTotal: 0, checklistDone: 0, commentCount: 0, attachmentCount: 0, archived: false, ...over}) as CardT;
const lane = (id: number, cards: CardT[], over: Partial<LaneT> = {}): LaneT =>
  ({id, name: `L${id}`, position: `a${id}`, colorHex: null, wipLimit: null, cardCount: cards.length, collapsed: false, archived: false, rev: '', cards, loaded: true, hasMore: false, ...over});
// Local noon, so the viewer's calendar day is 2026-11-04 in any time zone the tests run in.
const NOW = new Date(2026, 10, 4, 12);
const TODAY = '2026-11-04';

describe('dashboardStats', () => {
  it('is all zero for an empty board', () => {
    const s = dashboardStats([lane(1, [])], NOW);
    expect([s.total, s.done, s.open, s.overdue, s.dueSoon, s.dueLater, s.noDue]).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(s.people).toEqual([]);
    expect(s.attention).toEqual([]);
    expect(s.unassigned).toEqual({open: 0, overdue: 0, done: 0});
  });

  it('counts per lane, skipping archived cards, and keeps only a valid lane colour', () => {
    const s = dashboardStats([
      lane(1, [card(1), card(2, {archived: true})], {colorHex: '#12ab34'}),
      lane(2, [card(3)], {colorHex: 'red;}'}),
    ], NOW);
    expect(s.byLane.map(l => [l.laneId, l.count, l.color])).toEqual([[1, 1, '#12ab34'], [2, 1, null]]);
    expect(s.total).toBe(2);
  });

  it('splits open cards into overdue, due soon (today and day 7 inclusive), later and no due date', () => {
    const s = dashboardStats([lane(1, [
      card(1, {dueDate: '2026-11-03'}), card(2, {dueDate: '2026-11-03', completed: true}),
      card(3, {dueDate: TODAY}), card(4, {dueDate: '2026-11-11'}), card(5, {dueDate: '2026-11-12'}),
      card(6, {dueDate: 'junk'}), card(7),
    ])], NOW);
    expect(s.overdue).toBe(1);
    expect(s.dueSoon).toBe(2);
    expect(s.dueLater).toBe(1);
    expect(s.noDue).toBe(2);
    expect(s.done).toBe(1);
    expect(s.open).toBe(6);
    expect(s.overdue + s.dueSoon + s.dueLater + s.noDue).toBe(s.open);
  });

  it('lists what needs attention: late first (most late first), then by due day, never done cards', () => {
    const s = dashboardStats([
      lane(1, [card(1, {dueDate: '2026-11-06'}), card(2, {dueDate: '2026-11-02'}), card(3, {dueDate: '2026-10-30', completed: true})]),
      lane(2, [card(4, {dueDate: '2026-11-03'}), card(5, {dueDate: TODAY}), card(6, {dueDate: '2026-12-01'})]),
    ], NOW);
    expect(s.attention.map(a => a.card.id)).toEqual([2, 4, 5, 1]);
    expect(s.attention.map(a => a.late)).toEqual([true, true, false, false]);
    expect(s.attention[1]).toMatchObject({laneName: 'L2', day: '2026-11-03'});
  });

  it('counts each person (a card with several members counts for each), busiest first, and the unassigned', () => {
    const al = {id: 1, name: 'Al'};
    const bo = {id: 2, name: 'Bo'};
    const s = dashboardStats([lane(1, [
      card(1, {members: [bo, al], dueDate: '2026-11-01'}), card(2, {members: [al]}), card(3, {members: [bo], completed: true}),
      card(4), card(5, {members: [], dueDate: '2026-11-01'}), card(6, {completed: true}),
    ])], NOW);
    expect(s.people).toEqual([
      {id: 1, name: 'Al', open: 2, overdue: 1, done: 0},
      {id: 2, name: 'Bo', open: 1, overdue: 1, done: 1},
    ]);
    expect(s.unassigned).toEqual({open: 2, overdue: 1, done: 1});
  });

  it('breaks a tie in open cards by name', () => {
    const s = dashboardStats([lane(1, [card(1, {members: [{id: 9, name: 'Zed'}]}), card(2, {members: [{id: 3, name: 'Ann'}]})])], NOW);
    expect(s.people.map(p => p.name)).toEqual(['Ann', 'Zed']);
  });

  it('flags lists over their limit by the board rule (all cards in the list, more than the limit)', () => {
    const s = dashboardStats([
      lane(1, [card(1), card(2), card(3)], {wipLimit: 2}),
      lane(2, [card(4), card(5)], {wipLimit: 2}),
      lane(3, [card(6)], {wipLimit: 2, cardCount: 40}),
      lane(4, [card(7), card(8), card(9)]),
    ], NOW);
    expect(s.overLimit.map(l => l.laneId)).toEqual([1, 3]);
    expect(s.byLane.find(l => l.laneId === 2)?.over).toBe(false);
  });
});

describe('donePercent and barPct', () => {
  it('rounds the done share and is 0 on an empty board', () => {
    expect(donePercent({done: 0, total: 0})).toBe(0);
    expect(donePercent({done: 1, total: 3})).toBe(33);
    expect(donePercent({done: 3, total: 3})).toBe(100);
  });

  it('keeps a sliver for a small non-zero value and caps at 100', () => {
    expect(barPct(0, 10)).toBe(0);
    expect(barPct(5, 0)).toBe(0);
    expect(barPct(1, 1000)).toBe(2);
    expect(barPct(5, 10)).toBe(50);
    expect(barPct(20, 10)).toBe(100);
  });
});

describe('board views', () => {
  it('the dashboard is a known board view', () => expect(isBoardView('dashboard')).toBe(true));
});
