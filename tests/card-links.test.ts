import {describe, expect, it} from 'vitest';

import {kindFrom, storedLink} from '../src/server/card-links';
import {dropMirror, mirrorsByLane, mirrorsShown, placeMirror, stepBody} from '../src/app/boards/mirror-logic';
import type {MirrorT} from '../src/app/api';

/** Card links and mirrors (docs/product/features/card-links.md): the pure rules. */
describe('storedLink / kindFrom', () => {
  it('stores relates once, lower id first, from either card', () => {
    expect(storedLink(9, 4, 'relates')).toEqual({cardId: 4, linkedCardId: 9, kind: 'relates'});
    expect(storedLink(4, 9, 'relates')).toEqual({cardId: 4, linkedCardId: 9, kind: 'relates'});
  });

  it('duplicates: card_id duplicates linked_card_id; duplicated_by is the same row the other way', () => {
    expect(storedLink(4, 9, 'duplicates')).toEqual({cardId: 4, linkedCardId: 9, kind: 'duplicates'});
    expect(storedLink(4, 9, 'duplicated_by')).toEqual({cardId: 9, linkedCardId: 4, kind: 'duplicates'});
  });

  it('reads the kind from each card', () => {
    const row = storedLink(4, 9, 'duplicates');
    expect(kindFrom(4, row)).toBe('duplicates');
    expect(kindFrom(9, row)).toBe('duplicated_by');
    expect(kindFrom(4, storedLink(4, 9, 'relates'))).toBe('relates');
    expect(kindFrom(9, storedLink(4, 9, 'relates'))).toBe('relates');
    // Anything else (an old `blocks` row is never read, but never shown as blocking either).
    expect(kindFrom(4, {cardId: 4, kind: 'blocks'})).toBe('relates');
  });
});

const m = (id: number, laneId: number, position: string): MirrorT => ({id, laneId, position, source: null});

describe('mirror logic', () => {
  const all = [m(1, 10, 'a2'), m(2, 10, 'a0'), m(3, 20, 'a0'), m(4, 10, 'a1')];

  it('groups mirrors by list, in position order', () => {
    const by = mirrorsByLane(all);
    expect(by.get(10)!.map(x => x.id)).toEqual([2, 4, 1]);
    expect(by.get(20)!.map(x => x.id)).toEqual([3]);
    expect(mirrorsByLane(undefined).size).toBe(0);
  });

  it('a step up goes after the one two above (or to the top); a step down after the next one', () => {
    const lane = mirrorsByLane(all).get(10)!; // 2, 4, 1
    expect(stepBody(lane, 2, 'up')).toBeNull();
    expect(stepBody(lane, 4, 'up')).toEqual({laneId: 10, afterId: null});
    expect(stepBody(lane, 1, 'up')).toEqual({laneId: 10, afterId: 2});
    expect(stepBody(lane, 2, 'down')).toEqual({laneId: 10, afterId: 4});
    expect(stepBody(lane, 1, 'down')).toBeNull();
    expect(stepBody(lane, 99, 'down')).toBeNull();
  });

  it('places and drops one mirror without touching the others', () => {
    const moved = placeMirror(all, 3, 10, 'a3')!;
    expect(moved.find(x => x.id === 3)).toEqual(m(3, 10, 'a3'));
    expect(moved.find(x => x.id === 1)).toBe(all[0]);
    expect(dropMirror(all, 2)!.map(x => x.id)).toEqual([1, 3, 4]);
  });

  it('under a filter, only mirrors whose card matches show; a card you cannot open never does', () => {
    const seen: MirrorT = {...m(5, 10, 'a0'), source: {cardId: 7, boardId: 1, boardName: 'A', card: {id: 7, laneId: 10, title: 'x', position: 'a0', priority: 'high', dueDate: null, completed: false, checklistTotal: 0, checklistDone: 0, commentCount: 0, attachmentCount: 0, archived: false}}};
    const lane = [m(6, 10, 'a1'), seen];
    expect(mirrorsShown(lane, null)).toBe(lane);
    expect(mirrorsShown(lane, card => card.priority === 'high').map(x => x.id)).toEqual([5]);
    expect(mirrorsShown(lane, () => false)).toEqual([]);
  });
});
