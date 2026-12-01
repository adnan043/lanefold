import {describe, expect, it} from 'vitest';
import type {LaneT} from '../src/app/api';
import {moveCardInLanes} from '../src/app/board-state';
import {keyboardSlot} from '../src/app/boards/keyboard-dnd';

// FE-3: keyboard drag and drop moves between lanes, and never reorders a card it did not move.
const card = (id: number, laneId: number) => ({id, laneId, title: `c${id}`, position: String(id), priority: 'none', dueDate: null, completed: false, checklistTotal: 0, checklistDone: 0, commentCount: 0, attachmentCount: 0});
const lane = (id: number, ids: number[]) => ({id, name: `L${id}`, position: String(id), cards: ids.map(c => card(c, id)), cardCount: ids.length}) as unknown as LaneT;

const lanes = [lane(1, [11, 12, 13]), lane(2, [21, 22])];
const all = () => true;
const base = {lanes, laneOrder: [1, 2], visible: all, overCardId: null};

describe('keyboardSlot (FE-3)', () => {
  it('ArrowRight moves the card into the next lane at the same position', () => {
    expect(keyboardSlot({...base, code: 'ArrowRight', cardId: 11})).toEqual({kind: 'lane', laneId: 2, index: 0, anchorCardId: 21});
    expect(keyboardSlot({...base, code: 'ArrowRight', cardId: 13})).toEqual({kind: 'lane', laneId: 2, index: 2, anchorCardId: null});
  });

  it('a lane move applied to the board puts the card there, the source lane keeps its order', () => {
    const slot = keyboardSlot({...base, code: 'ArrowRight', cardId: 11});
    if (slot?.kind !== 'lane') throw new Error('expected a lane slot');
    const next = moveCardInLanes(lanes, 11, slot.laneId, slot.index);
    expect(next[0]!.cards.map(c => c.id)).toEqual([12, 13]);
    expect(next[1]!.cards.map(c => c.id)).toEqual([11, 21, 22]);
    // From there, ArrowLeft brings it back to its first lane.
    expect(keyboardSlot({...base, lanes: next, code: 'ArrowLeft', cardId: 11})).toEqual({kind: 'lane', laneId: 1, index: 0, anchorCardId: 12});
  });

  it('follows the lanes as drawn (RTL, pinned): the screen order wins', () => {
    expect(keyboardSlot({...base, laneOrder: [2, 1], code: 'ArrowRight', cardId: 11})).toBeNull();
    expect(keyboardSlot({...base, laneOrder: [2, 1], code: 'ArrowLeft', cardId: 11})).toMatchObject({kind: 'lane', laneId: 2});
  });

  it('ArrowDown / ArrowUp step through the visible cards of the same lane', () => {
    expect(keyboardSlot({...base, code: 'ArrowDown', cardId: 11})).toEqual({kind: 'reorder', cardId: 12});
    expect(keyboardSlot({...base, code: 'ArrowDown', cardId: 11, overCardId: 12})).toEqual({kind: 'reorder', cardId: 13});
    expect(keyboardSlot({...base, code: 'ArrowDown', cardId: 11, overCardId: 13})).toBeNull();
    expect(keyboardSlot({...base, code: 'ArrowUp', cardId: 11})).toBeNull();
    expect(keyboardSlot({...base, code: 'ArrowUp', cardId: 11, overCardId: 12})).toEqual({kind: 'reorder', cardId: 11});
    expect(keyboardSlot({...base, code: 'ArrowDown', cardId: 21})).toEqual({kind: 'reorder', cardId: 22});
  });

  it('skips cards hidden by a filter', () => {
    const visible = (id: number) => id !== 12 && id !== 21;
    expect(keyboardSlot({...base, visible, code: 'ArrowDown', cardId: 11})).toEqual({kind: 'reorder', cardId: 13});
    expect(keyboardSlot({...base, visible, code: 'ArrowRight', cardId: 11})).toEqual({kind: 'lane', laneId: 2, index: 1, anchorCardId: 22});
  });

  it('no lane on that side, or another key: no move', () => {
    expect(keyboardSlot({...base, code: 'ArrowLeft', cardId: 11})).toBeNull();
    expect(keyboardSlot({...base, code: 'ArrowRight', cardId: 21})).toBeNull();
    expect(keyboardSlot({...base, code: 'KeyA', cardId: 11})).toBeNull();
    expect(keyboardSlot({...base, code: 'ArrowRight', cardId: 99})).toBeNull();
  });
});
