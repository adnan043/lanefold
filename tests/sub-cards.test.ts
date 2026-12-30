import {describe, expect, it} from 'vitest';

import {linkRefusal, parseSubCardBody, SUB_CARDS_PER_PARENT, subCardTitle} from '../src/server/sub-cards';
import {hasSubCardMeta, subCardProgress} from '../src/app/boards/sub-card-logic';
import type {CardT} from '../src/app/api';
import {sortRows} from '../src/app/boards/views/view-logic';

/** Sub-cards (docs/product/features/sub-cards.md): the pure rules. */
describe('parseSubCardBody', () => {
  it('takes a new title (trimmed) or an existing card id, never both', () => {
    expect(parseSubCardBody({title: '  Write copy  '})).toEqual({ok: true, value: {title: 'Write copy'}});
    expect(parseSubCardBody({cardId: 42})).toEqual({ok: true, value: {cardId: 42}});
    expect(parseSubCardBody({title: 'x', cardId: 42}).ok).toBe(false);
    expect(parseSubCardBody({}).ok).toBe(false);
  });

  it('refuses a bad title or id with the field named', () => {
    const empty = parseSubCardBody({title: '   '});
    expect(empty.ok === false && Object.keys(empty.errors)).toEqual(['title']);
    expect(parseSubCardBody({title: 'a'.repeat(201)}).ok).toBe(false);
    expect(parseSubCardBody({title: 'a'.repeat(200)}).ok).toBe(true);
    for (const cardId of [0, -1, 1.5, '7', 2_147_483_648, null]) {
      const r = parseSubCardBody({cardId});
      expect(r.ok === false && Object.keys(r.errors), String(cardId)).toEqual(['cardId']);
    }
  });
});

describe('linkRefusal', () => {
  const ok = {parentId: 1, parentParentId: null, parentSubCount: 0, child: {id: 2, onBoard: true, archived: false, parentId: null, subCount: 0}};

  it('lets an open card of the board with no parent and no sub-cards become a sub-card', () => {
    expect(linkRefusal(ok)).toBeNull();
    // A new card (no child yet): only the parent's rules apply.
    expect(linkRefusal({...ok, child: null})).toBeNull();
  });

  it('keeps one level: a sub-card has no sub-cards, a card with sub-cards is no sub-card', () => {
    expect(linkRefusal({...ok, parentParentId: 9})).toBe('is_sub_card');
    expect(linkRefusal({...ok, parentParentId: 9, child: null})).toBe('is_sub_card');
    expect(linkRefusal({...ok, child: {...ok.child, subCount: 1}})).toBe('has_sub_cards');
  });

  it('refuses the card itself, a card of another board (one answer for missing too), one already linked; an archived card of the board may be linked (Undo)', () => {
    expect(linkRefusal({...ok, child: {...ok.child, id: 1}})).toBe('self');
    expect(linkRefusal({...ok, child: {...ok.child, onBoard: false}})).toBe('not_on_board');
    expect(linkRefusal({...ok, child: {...ok.child, archived: true}})).toBeNull();
    expect(linkRefusal({...ok, child: {...ok.child, parentId: 1}})).toBe('has_parent');
    expect(linkRefusal({...ok, child: {...ok.child, parentId: 7}})).toBe('has_parent');
  });

  it(`caps a parent at ${SUB_CARDS_PER_PARENT} sub-cards`, () => {
    expect(linkRefusal({...ok, parentSubCount: SUB_CARDS_PER_PARENT - 1})).toBeNull();
    expect(linkRefusal({...ok, parentSubCount: SUB_CARDS_PER_PARENT})).toBe('sub_card_limit');
    expect(linkRefusal({...ok, parentSubCount: SUB_CARDS_PER_PARENT, child: null})).toBe('sub_card_limit');
  });
});

describe('subCardTitle', () => {
  it('cuts a checklist item to a card title (200 characters), trimmed, never empty', () => {
    expect(subCardTitle('  Buy milk ')).toBe('Buy milk');
    expect(subCardTitle('x'.repeat(300))).toHaveLength(200);
    expect(subCardTitle('   ')).toBe('Untitled');
  });
});

describe('card face', () => {
  const card = (extra: Partial<CardT>): CardT =>
    ({id: 1, laneId: 1, title: 'c', position: 'a0', priority: 'none', dueDate: null, completed: false, checklistTotal: 0, checklistDone: 0, commentCount: 0, attachmentCount: 0, archived: false, ...extra}) as CardT;

  it('shows progress only on a parent, and the parent mark only on a sub-card', () => {
    expect(subCardProgress(card({}))).toBeNull();
    expect(subCardProgress(card({subTotal: 0, subDone: 0}))).toBeNull();
    expect(subCardProgress(card({subTotal: 5, subDone: 2}))).toEqual({done: 2, total: 5, complete: false});
    expect(subCardProgress(card({subTotal: 3, subDone: 3}))).toEqual({done: 3, total: 3, complete: true});
    expect(hasSubCardMeta(card({}))).toBe(false);
    expect(hasSubCardMeta(card({parentId: null}))).toBe(false);
    expect(hasSubCardMeta(card({parentId: 4}))).toBe(true);
    expect(hasSubCardMeta(card({subTotal: 1, subDone: 0}))).toBe(true);
  });
});

describe('table view', () => {
  it('sorts the Sub-cards column by share done, cards with none last in both directions', () => {
    const row = (id: number, subTotal?: number, subDone?: number) => ({
      card: {id, laneId: 1, title: `c${id}`, position: `a${id}`, priority: 'none', dueDate: null, completed: false, checklistTotal: 0, checklistDone: 0, commentCount: 0, attachmentCount: 0, archived: false, subTotal, subDone} as CardT,
      laneId: 1,
      laneName: 'L',
      laneIndex: 0,
    });
    const rows = [row(1, 4, 1), row(2), row(3, 2, 2), row(4, 3, 0)];
    expect(sortRows(rows, {key: 'subcards', dir: 'asc'}).map(r => r.card.id)).toEqual([4, 1, 3, 2]);
    expect(sortRows(rows, {key: 'subcards', dir: 'desc'}).map(r => r.card.id)).toEqual([3, 1, 4, 2]);
  });
});
