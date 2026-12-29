import {describe, expect, it} from 'vitest';

import {parseSearchQuery} from '../src/lib/search-query';
import {paletteSearch, uniqueCards} from '../src/app/palette/search-state';

/** What the palette shows for a query, and the search screen's pages joined without repeats. */
describe('palette search state', () => {
  const data = {cards: [{id: 1}]};
  const state = (typed: string, rested: string, d: typeof data | undefined = data) => paletteSearch(parseSearchQuery(typed), parseSearchQuery(rested), d);

  it('shows the results of a valid query', () => {
    expect(state('launch', 'launch')).toEqual({refused: false, found: data});
  });

  it('a refused query clears the previous results at once and says so', () => {
    expect(state('priority:hot', 'launch')).toEqual({refused: true, found: undefined});
    expect(state('priority:hot', 'priority:hot')).toEqual({refused: true, found: undefined});
    expect(state('label:bug priority:highdnd-kit', 'label:bug')).toEqual({refused: true, found: undefined});
  });

  it('while a fixed query rests, the refused one shows no stale results either', () => {
    expect(state('priority:high', 'priority:hot')).toEqual({refused: false, found: undefined});
  });

  it('a query too short to search shows no server results', () => {
    expect(state('a', 'a')).toEqual({refused: false, found: undefined});
  });
});

describe('search pages joined', () => {
  it('keeps the first of each card id, in order', () => {
    const pages = [{cards: [{id: 3}, {id: 2}]}, {cards: [{id: 2}, {id: 1}]}];
    expect(uniqueCards(pages).map(c => c.id)).toEqual([3, 2, 1]);
    expect(uniqueCards(undefined)).toEqual([]);
  });
});
