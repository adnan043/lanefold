import {describe, expect, it} from 'vitest';

import type {CardT, LaneT} from '../src/app/api';
import {
  applyRowChange,
  buildSwimRows,
  cardDragId,
  cellDropId,
  dropPlace,
  parseDragId,
  readGroupChoice,
  rowChange,
  rowKeysOf,
  writeGroupChoice,
} from '../src/app/boards/swimlane-logic';

// Swimlanes (docs/product/features/swimlanes.md): rows, what a drop sends, where it lands.
const card = (id: number, over: Partial<CardT> = {}): CardT => ({id, laneId: 1, title: `C${id}`, priority: 'none', members: [], labels: [], ...over}) as CardT;
const lane = (id: number, cards: CardT[]): LaneT => ({id, name: `L${id}`, cards, cardCount: cards.length, loaded: true, hasMore: false}) as LaneT;

const ana = {id: 1, name: 'Ana'};
const raj = {id: 2, name: 'Raj'};
const bug = {id: 10, name: 'Bug', colorHex: '#CC3333'};
const design = {id: 11, name: 'Design', colorHex: '#3366CC'};

describe('rows', () => {
  const lanes = [
    lane(1, [card(1, {members: [ana, raj], labels: [bug], priority: 'high'}), card(2, {priority: 'urgent'})]),
    lane(2, [card(3, {members: [raj], labels: [bug, design], priority: 'bogus'})]),
  ];

  it('a card with two people (labels) is in both rows; with none, in the "none" row', () => {
    expect(rowKeysOf(lanes[0]!.cards[0]!, 'assignee')).toEqual(['m:1', 'm:2']);
    expect(rowKeysOf(lanes[0]!.cards[1]!, 'assignee')).toEqual(['none']);
    expect(rowKeysOf(lanes[1]!.cards[0]!, 'label')).toEqual(['l:10', 'l:11']);
    expect(rowKeysOf(lanes[1]!.cards[0]!, 'priority')).toEqual(['p:none']);
  });

  it('by assignee: people by name, "none" last, every lane kept in every row', () => {
    const rows = buildSwimRows(lanes, 'assignee', {hideEmpty: true});
    expect(rows.map(r => [r.key, r.name, r.cardCount])).toEqual([['m:1', 'Ana', 1], ['m:2', 'Raj', 2], ['none', null, 1]]);
    expect(rows[1]!.lanes.map(l => [l.id, l.cards.map(c => c.id)])).toEqual([[1, [1]], [2, [3]]]);
  });

  it('empty target rows: board people, labels and every priority, unless hidden', () => {
    const targets = {people: [ana, raj, {id: 3, name: 'Bea'}], labels: [bug, design, {id: 12, name: 'Copy', colorHex: '#22AA55'}]};
    expect(buildSwimRows(lanes, 'assignee', {targets}).map(r => r.key)).toEqual(['m:1', 'm:3', 'm:2', 'none']);
    expect(buildSwimRows(lanes, 'label', {targets}).map(r => r.key)).toEqual(['l:10', 'l:12', 'l:11', 'none']);
    expect(buildSwimRows(lanes, 'priority').map(r => r.key)).toEqual(['p:urgent', 'p:high', 'p:medium', 'p:low', 'p:none']);
    expect(buildSwimRows(lanes, 'priority', {hideEmpty: true}).map(r => r.key)).toEqual(['p:urgent', 'p:high', 'p:none']);
    const empty = buildSwimRows([lane(1, [])], 'label', {targets: {people: [], labels: [design]}});
    expect(empty.map(r => [r.key, r.colorHex, r.cardCount])).toEqual([['l:11', '#3366CC', 0], ['none', null, 0]]);
  });

  it('the board filter applies first', () => {
    const rows = buildSwimRows(lanes, 'priority', {hideEmpty: true, match: c => c.id !== 2});
    expect(rows.map(r => r.key)).toEqual(['p:high', 'p:none']);
  });
});

describe('a drop into another row', () => {
  const c = card(1, {members: [ana], labels: [bug], priority: 'high'});

  it('priority: set it, unless it already is', () => {
    expect(rowChange('priority', 'p:high', 'p:low', c)).toEqual([{action: 'set_priority', priority: 'low'}]);
    expect(rowChange('priority', 'p:low', 'p:high', c)).toEqual([]);
    expect(rowChange('priority', 'p:high', 'p:high', c)).toEqual([]);
  });

  it('assignee: swap the person; from "no one" add; to "no one" remove everyone', () => {
    expect(rowChange('assignee', 'm:1', 'm:2', c)).toEqual([{action: 'assign', userId: 2}, {action: 'unassign', userId: 1}]);
    expect(rowChange('assignee', 'm:1', 'm:2', card(1, {members: [ana, raj]}))).toEqual([{action: 'unassign', userId: 1}]);
    expect(rowChange('assignee', 'none', 'm:2', card(1))).toEqual([{action: 'assign', userId: 2}]);
    expect(rowChange('assignee', 'm:1', 'none', card(1, {members: [ana, raj]}))).toEqual([{action: 'unassign', userId: 1}, {action: 'unassign', userId: 2}]);
  });

  it('label: swap the label; from "no label" add; to "no label" remove them all', () => {
    expect(rowChange('label', 'l:10', 'l:11', c)).toEqual([{action: 'label_add', labelId: 11}, {action: 'label_remove', labelId: 10}]);
    expect(rowChange('label', 'none', 'l:11', card(1))).toEqual([{action: 'label_add', labelId: 11}]);
    expect(rowChange('label', 'l:10', 'none', card(1, {labels: [bug, design]}))).toEqual([{action: 'label_remove', labelId: 10}, {action: 'label_remove', labelId: 11}]);
  });

  it('the optimistic card matches what the requests will do', () => {
    const names = {people: new Map([[2, 'Raj']]), labels: new Map([[11, {name: 'Design', colorHex: '#3366CC'}]])};
    const moved = applyRowChange(c, rowChange('assignee', 'm:1', 'm:2', c), names);
    expect(moved.members).toEqual([{id: 2, name: 'Raj'}]);
    expect(rowKeysOf(moved, 'assignee')).toEqual(['m:2']);
    const relabelled = applyRowChange(c, rowChange('label', 'l:10', 'l:11', c), names);
    expect(relabelled.labels).toEqual([design]);
    expect(applyRowChange(c, [{action: 'set_priority', priority: 'low'}], names).priority).toBe('low');
  });
});

describe('where a drop lands in the whole lane', () => {
  // The lane holds 1..5; the cell (one row) shows 2 and 4 only.
  const full = lane(1, [card(1), card(2), card(3), card(4), card(5)]);
  const cell = [full.cards[1]!, full.cards[3]!];

  it('after the cell card above the drop point', () => {
    expect(dropPlace(full, cell, 9, 1)).toEqual({afterId: 2});
    expect(dropPlace(full, cell, 9, 2)).toEqual({afterId: 4});
  });

  it('at the top: right after whatever sits before the cell’s first card', () => {
    expect(dropPlace(full, cell, 9, 0)).toEqual({afterId: 1});
    expect(dropPlace(full, [full.cards[0]!], 9, 0)).toEqual({afterId: null});
  });

  it('an empty cell keeps the card in its own lane, else last', () => {
    expect(dropPlace(full, [], 3, 0)).toBe('keep');
    expect(dropPlace(full, [], 9, 0)).toBe('last');
    expect(dropPlace(full, [full.cards[2]!], 3, 0)).toBe('keep');
  });
});

describe('drag ids and the stored choice', () => {
  it('round-trips card and cell ids; anything else is null', () => {
    expect(parseDragId(cardDragId('m:2', 7))).toEqual({type: 'card', row: 'm:2', id: 7});
    expect(parseDragId(cellDropId('none', 3))).toEqual({type: 'cell', row: 'none', id: 3});
    for (const bad of ['card-7', 'drop-3', 'sc|m:2|x', 'sc||7', 42]) expect(parseDragId(bad), String(bad)).toBeNull();
  });

  it('reads and writes the choice; junk reads as no grouping', () => {
    expect(readGroupChoice(writeGroupChoice('label', true))).toEqual({by: 'label', hideEmpty: true});
    expect(readGroupChoice(writeGroupChoice('priority', false))).toEqual({by: 'priority', hideEmpty: false});
    expect(readGroupChoice(null)).toEqual({by: 'none', hideEmpty: false});
    expect(readGroupChoice('hack:hide')).toEqual({by: 'none', hideEmpty: true});
  });
});
