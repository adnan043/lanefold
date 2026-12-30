import {describe, expect, it} from 'vitest';

import {groupByWeight} from '../src/server/workspace-export';

const card = (id: number, comment_count = 0, checklist_total = 0) => ({id, comment_count, checklist_total});

describe('workspace export: cards whose children are loaded together', () => {
  it('keeps light cards in one group and splits heavy ones, in order', () => {
    const light = Array.from({length: 250}, (_, i) => card(i));
    expect(groupByWeight(light)).toEqual([light]);
    // 200 comments of up to 5,000 characters each: a million characters a card, four cards a group.
    const heavy = Array.from({length: 10}, (_, i) => card(i, 900));
    expect(groupByWeight(heavy).map(g => g.length)).toEqual([4, 4, 2]);
    expect(groupByWeight(heavy).flat()).toEqual(heavy);
    expect(groupByWeight([card(1, 200, 2000)], 10)).toHaveLength(1);
    expect(groupByWeight([])).toEqual([]);
  });
});
