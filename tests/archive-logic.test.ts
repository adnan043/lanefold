import {describe, expect, it} from 'vitest';

import {countLabel, groupByWhen, matchesSearch, whenGroup} from '../src/app/boards/archive-logic';

// Local times, so the viewer's calendar is the same in any time zone the tests run in.
const NOW = new Date(2026, 11, 28, 15, 0);
const at = (d: Date) => d.toISOString();

describe('whenGroup', () => {
  it('is today for anything earlier on the same local day', () => {
    expect(whenGroup(at(new Date(2026, 11, 28, 0, 5)), NOW)).toBe('today');
  });

  it('is this week within the last 7 days, earlier after that', () => {
    expect(whenGroup(at(new Date(2026, 11, 27, 23, 59)), NOW)).toBe('week');
    expect(whenGroup(at(new Date(2026, 11, 21, 16, 0)), NOW)).toBe('week');
    expect(whenGroup(at(new Date(2026, 11, 21, 14, 0)), NOW)).toBe('earlier');
  });

  it('puts a missing or broken date in earlier', () => {
    expect(whenGroup(null, NOW)).toBe('earlier');
    expect(whenGroup('not a date', NOW)).toBe('earlier');
  });
});

describe('groupByWhen', () => {
  it('keeps the given order inside a group, the groups in fixed order, and drops empty groups', () => {
    const items = [
      {id: 1, archivedAt: at(new Date(2026, 11, 28, 9))},
      {id: 2, archivedAt: at(new Date(2026, 10, 1))},
      {id: 3, archivedAt: at(new Date(2026, 11, 28, 8))},
      {id: 4, archivedAt: null},
    ];
    expect(groupByWhen(items, NOW).map(g => [g.group, g.items.map(i => i.id)])).toEqual([
      ['today', [1, 3]],
      ['earlier', [2, 4]],
    ]);
    expect(groupByWhen([], NOW)).toEqual([]);
  });
});

describe('matchesSearch', () => {
  it('matches every word, ignoring case and accents, in any order', () => {
    expect(matchesSearch('Café menu redesign', 'cafe')).toBe(true);
    expect(matchesSearch('Café menu redesign', 'REDESIGN  menu')).toBe(true);
    expect(matchesSearch('Café menu redesign', 'menu logo')).toBe(false);
  });

  it('lets everything through on an empty or blank query', () => {
    expect(matchesSearch('anything', '')).toBe(true);
    expect(matchesSearch('anything', '   ')).toBe(true);
  });
});

describe('countLabel', () => {
  it('adds a plus while more pages are on the server', () => {
    expect(countLabel(12, false)).toBe('12');
    expect(countLabel(50, true)).toBe('50+');
  });
});
