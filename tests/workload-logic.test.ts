import {describe, expect, it} from 'vitest';

import {filterToPerson, heatLevel, heatMax, shownLanes, splitEstimate} from '../src/app/boards/views/workload-logic';
import {isBoardView} from '../src/app/boards/views/view-logic';
import {shapeWorkload} from '../src/server/routes/board-workload';

const row = (user_id: number | null, lane_id: number, open: number, overdue = 0, soon = 0, est = 0, name: string | null = user_id === null ? null : `P${user_id}`) => ({user_id, name, lane_id, open, overdue, soon, est});

describe('workload view logic', () => {
  it('is a known board view', () => expect(isBoardView('workload')).toBe(true));

  const t = (open: number, lanes: {laneId: number; count: number}[] = []) => ({open, overdue: 0, dueSoon: 0, estimateMinutes: 0, lanes});

  it('the heat map\'s fullest cell counts people and the unassigned row, and is at least 1', () => {
    expect(heatMax({people: [], unassigned: null})).toBe(1);
    expect(heatMax({people: [{id: 1, name: 'A', ...t(5, [{laneId: 1, count: 2}, {laneId: 2, count: 3}])}], unassigned: t(7, [{laneId: 1, count: 7}])})).toBe(7);
  });

  it('shades a cell in four even steps of the fullest cell, and none for zero', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map(n => heatLevel(n, 8))).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
    expect(heatLevel(1, 100)).toBe(1); // a single card is never invisible
    expect(heatLevel(3, 0)).toBe(0);
  });

  it('gives a column only to lists with open cards, in board order', () => {
    const lanes = [{id: 1, name: 'To do'}, {id: 2, name: 'Doing'}, {id: 3, name: 'Done'}];
    const people = [{id: 1, name: 'A', ...t(2, [{laneId: 2, count: 2}, {laneId: 3, count: 0}])}];
    expect(shownLanes({lanes, people, unassigned: t(1, [{laneId: 1, count: 1}])}).map(l => l.id)).toEqual([1, 2]);
    expect(shownLanes({lanes, people: [], unassigned: null})).toEqual([]);
  });

  it('splits estimates into hours and minutes', () => {
    expect(splitEstimate(0)).toEqual({hours: 0, minutes: 0});
    expect(splitEstimate(90)).toEqual({hours: 1, minutes: 30});
    expect(splitEstimate(125.4)).toEqual({hours: 2, minutes: 5});
    expect(splitEstimate(-5)).toEqual({hours: 0, minutes: 0});
  });

  it('filtering to a person keeps the other criteria and replaces the members', () => {
    expect(filterToPerson({text: 'x', memberIds: [1, 2], due: 'week' as const}, 9)).toEqual({text: 'x', memberIds: [9], due: 'week'});
  });
});

describe('shapeWorkload (server)', () => {
  it('sums lanes per person, busiest first, and gathers the unassigned rows', () => {
    const out = shapeWorkload([row(1, 10, 2, 1, 1, 30), row(1, 11, 1, 0, 0, 0), row(2, 10, 5, 0, 2, 120), row(null, 10, 4, 1, 0, 0)]);
    expect(out.people.map(p => [p.id, p.open, p.overdue, p.dueSoon, p.estimateMinutes])).toEqual([[2, 5, 0, 2, 120], [1, 3, 1, 1, 30]]);
    expect(out.people[1]!.lanes).toEqual([{laneId: 10, count: 2}, {laneId: 11, count: 1}]);
    expect(out.unassigned).toMatchObject({open: 4, overdue: 1});
    expect(out.truncated).toBe(false);
  });

  it('breaks ties by name then id, caps the list and says so', () => {
    const rows = [3, 2, 1].map(id => row(id, 10, 1));
    const out = shapeWorkload(rows, 2);
    expect(out.people.map(p => p.id)).toEqual([1, 2]);
    expect(out.truncated).toBe(true);
  });

  it('an empty board has no people and no unassigned row', () => {
    expect(shapeWorkload([])).toEqual({people: [], unassigned: null, truncated: false});
  });
});
