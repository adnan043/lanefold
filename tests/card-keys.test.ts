import {describe, expect, it} from 'vitest';

import type {CardT, LaneT} from '../src/app/api';
import {
  assignToggle,
  cardCommand,
  type CardKeyContext,
  gateCommand,
  isControl,
  isTyping,
  laneStep,
  pickCard,
  priorityFor,
  reorderStep,
  resolveCardKey,
} from '../src/app/boards/card-keys';

const base = {key: '', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, defaultPrevented: false};
const press = (key: string, code: string, extra: Partial<typeof base> = {}) => ({...base, key, code, ...extra});
const letter = (l: string, extra: Partial<typeof base> = {}) => press(l, `Key${l.toUpperCase()}`, extra);

const idle: CardKeyContext = {enabled: true, typing: false, overlay: false, dragging: false, onControl: false, panel: false, chord: false};

const card = (id: number, laneId: number, priority = 'none'): CardT => ({
  id, laneId, title: `Card ${id}`, position: String(id), priority, dueDate: null, completed: false, checklistTotal: 0, checklistDone: 0, commentCount: 0, attachmentCount: 0, archived: false,
});
const lane = (id: number, cardIds: number[], extra: Partial<LaneT> = {}): LaneT => ({
  id, name: `Lane ${id}`, position: String(id), colorHex: null, wipLimit: null, cardCount: cardIds.length, collapsed: false, archived: false, rev: '', cards: cardIds.map(c => card(c, id)), loaded: true, hasMore: false, ...extra,
});

describe('cardCommand: every key', () => {
  it('Enter opens the card', () => {
    expect(cardCommand(press('Enter', 'Enter'))).toEqual({kind: 'open'});
    expect(cardCommand(press('Enter', 'NumpadEnter'))).toEqual({kind: 'open'});
  });
  it('E, L, M, D open the card with the matching control', () => {
    expect(cardCommand(letter('e'))).toEqual({kind: 'quick', target: 'title'});
    expect(cardCommand(letter('l'))).toEqual({kind: 'quick', target: 'labels'});
    expect(cardCommand(letter('m'))).toEqual({kind: 'quick', target: 'members'});
    expect(cardCommand(letter('d'))).toEqual({kind: 'quick', target: 'dates'});
  });
  it('reads the letter on the key (Dvorak) and the key position on non-Latin layouts', () => {
    expect(cardCommand(press('e', 'KeyD'))).toEqual({kind: 'quick', target: 'title'});
    expect(cardCommand(press('д', 'KeyL'))).toEqual({kind: 'quick', target: 'labels'});
    expect(cardCommand(press('E', 'KeyE', {shiftKey: true}))).toBeNull();
  });
  it('Space assigns or unassigns me', () => {
    expect(cardCommand(press(' ', 'Space'))).toEqual({kind: 'assign'});
  });
  it('1 to 4 set the priority, from the main row or the number pad', () => {
    expect(cardCommand(press('1', 'Digit1'))).toEqual({kind: 'priority', level: 1});
    expect(cardCommand(press('2', 'Digit2'))).toEqual({kind: 'priority', level: 2});
    expect(cardCommand(press('3', 'Numpad3'))).toEqual({kind: 'priority', level: 3});
    expect(cardCommand(press('4', 'Digit4'))).toEqual({kind: 'priority', level: 4});
    expect(cardCommand(press('5', 'Digit5'))).toBeNull();
    expect(cardCommand(press('0', 'Digit0'))).toBeNull();
  });
  it('never reads a number pad key that types no digit (Num Lock off: arrows, Home, End)', () => {
    expect(cardCommand(press('ArrowDown', 'Numpad2'))).toBeNull();
    expect(cardCommand(press('End', 'Numpad1'))).toBeNull();
    expect(cardCommand(press('ArrowLeft', 'Numpad4'))).toBeNull();
    expect(cardCommand(press('2', 'Numpad2'))).toEqual({kind: 'priority', level: 2});
    expect(cardCommand(press('Unidentified', 'Digit1'))).toBeNull();
  });
  it('takes the digit row on AZERTY (unshifted key is not a digit; Shift gives the digit)', () => {
    expect(cardCommand(press('&', 'Digit1'))).toEqual({kind: 'priority', level: 1});
    expect(cardCommand(press('1', 'Digit1', {shiftKey: true}))).toEqual({kind: 'priority', level: 1});
  });
  it('[ and ] move to the previous and next list', () => {
    expect(cardCommand(press('[', 'BracketLeft'))).toEqual({kind: 'lane', step: -1});
    expect(cardCommand(press(']', 'BracketRight'))).toEqual({kind: 'lane', step: 1});
    // A layout with a letter on that key (German ü) still uses the physical key.
    expect(cardCommand(press('ü', 'BracketLeft'))).toEqual({kind: 'lane', step: -1});
    // A dead key types nothing by itself: left alone.
    expect(cardCommand(press('Dead', 'BracketLeft'))).toBeNull();
  });
  it('Shift+Up and Shift+Down reorder; plain arrows do not', () => {
    expect(cardCommand(press('ArrowUp', 'ArrowUp', {shiftKey: true}))).toEqual({kind: 'reorder', step: -1});
    expect(cardCommand(press('ArrowDown', 'ArrowDown', {shiftKey: true}))).toEqual({kind: 'reorder', step: 1});
    expect(cardCommand(press('ArrowUp', 'ArrowUp'))).toBeNull();
    expect(cardCommand(press('ArrowLeft', 'ArrowLeft', {shiftKey: true}))).toBeNull();
  });
  it('leaves every other key alone (x, n, g, /, ?, Escape belong to other shortcuts)', () => {
    for (const k of ['x', 'n', 'g', 'c', 'b']) expect(cardCommand(letter(k))).toBeNull();
    expect(cardCommand(press('/', 'Slash'))).toBeNull();
    expect(cardCommand(press('?', 'Slash', {shiftKey: true}))).toBeNull();
    expect(cardCommand(press('Escape', 'Escape'))).toBeNull();
    expect(cardCommand(press('Tab', 'Tab'))).toBeNull();
  });
  it('never fires with Ctrl, Cmd or Alt held, on a repeat, or with Shift on anything but the arrows and digits', () => {
    expect(cardCommand(letter('l', {ctrlKey: true}))).toBeNull();
    expect(cardCommand(letter('l', {metaKey: true}))).toBeNull();
    expect(cardCommand(letter('l', {altKey: true}))).toBeNull();
    expect(cardCommand(press('ArrowUp', 'ArrowUp', {shiftKey: true, ctrlKey: true}))).toBeNull();
    expect(cardCommand(press('1', 'Digit1', {altKey: true}))).toBeNull();
    expect(cardCommand(letter('m', {repeat: true}))).toBeNull();
    expect(cardCommand(press('ArrowDown', 'ArrowDown', {shiftKey: true, repeat: true}))).toBeNull();
    expect(cardCommand(press(' ', 'Space', {shiftKey: true}))).toBeNull();
    expect(cardCommand(press('Enter', 'Enter', {shiftKey: true}))).toBeNull();
    expect(cardCommand(press('{', 'BracketLeft', {shiftKey: true}))).toBeNull();
  });
});

describe('resolveCardKey: when keys are ignored', () => {
  it('runs in the plain case', () => {
    expect(resolveCardKey(letter('l'), idle)).toEqual({kind: 'quick', target: 'labels'});
  });
  it('is off when single-key shortcuts are turned off (WCAG 2.1.4)', () => {
    expect(resolveCardKey(letter('l'), {...idle, enabled: false})).toBeNull();
    expect(resolveCardKey(press(' ', 'Space'), {...idle, enabled: false})).toBeNull();
  });
  it('is off while typing in a field', () => {
    expect(resolveCardKey(letter('l'), {...idle, typing: true})).toBeNull();
    expect(resolveCardKey(press('1', 'Digit1'), {...idle, typing: true})).toBeNull();
  });
  it('is off while a dialog, menu or popover is open, and during a drag', () => {
    expect(resolveCardKey(letter('m'), {...idle, overlay: true})).toBeNull();
    expect(resolveCardKey(letter('m'), {...idle, dragging: true})).toBeNull();
  });
  it('leaves the second key of a "g then letter" chord alone (g m is My Day, not Members)', () => {
    expect(resolveCardKey(letter('m'), {...idle, chord: true})).toBeNull();
  });
  it('leaves a handled key alone', () => {
    expect(resolveCardKey(letter('m', {defaultPrevented: true}), idle)).toBeNull();
  });
  it('leaves Enter and Space to a focused button or link (they press it)', () => {
    expect(resolveCardKey(press('Enter', 'Enter'), {...idle, onControl: true})).toBeNull();
    expect(resolveCardKey(press(' ', 'Space'), {...idle, onControl: true})).toBeNull();
    // Letters still work from a card's own buttons.
    expect(resolveCardKey(letter('d'), {...idle, onControl: true})).toEqual({kind: 'quick', target: 'dates'});
  });
  it('in the open card panel: Enter (the card is open) and Space (it scrolls the panel) are left alone, the other keys work', () => {
    expect(resolveCardKey(press('Enter', 'Enter'), {...idle, panel: true})).toBeNull();
    expect(resolveCardKey(press(' ', 'Space'), {...idle, panel: true})).toBeNull();
    expect(resolveCardKey(press('1', 'Digit1'), {...idle, panel: true})).toEqual({kind: 'priority', level: 1});
    expect(resolveCardKey(letter('e'), {...idle, panel: true})).toEqual({kind: 'quick', target: 'title'});
  });
});

describe('gateCommand: read-only viewers', () => {
  it('lets everyone open a card', () => {
    expect(gateCommand({kind: 'open'}, false)).toBe('run');
  });
  it('turns every write key into the view-only note for a viewer', () => {
    for (const cmd of [
      {kind: 'quick', target: 'title'},
      {kind: 'quick', target: 'labels'},
      {kind: 'quick', target: 'members'},
      {kind: 'quick', target: 'dates'},
      {kind: 'assign'},
      {kind: 'priority', level: 2},
      {kind: 'lane', step: 1},
      {kind: 'reorder', step: -1},
    ] as const) {
      expect(gateCommand(cmd, false)).toBe('view-only');
      expect(gateCommand(cmd, true)).toBe('run');
    }
  });
});

describe('priorityFor', () => {
  it('maps 1 to 4 to the app priorities, highest first', () => {
    expect(priorityFor('none', 1)).toBe('urgent');
    expect(priorityFor('none', 2)).toBe('high');
    expect(priorityFor('low', 3)).toBe('medium');
    expect(priorityFor('urgent', 4)).toBe('low');
  });
  it('clears to none when the card already has that priority', () => {
    expect(priorityFor('urgent', 1)).toBe('none');
    expect(priorityFor('high', 2)).toBe('none');
    expect(priorityFor('medium', 3)).toBe('none');
    expect(priorityFor('low', 4)).toBe('none');
  });
});

describe('laneStep: [ and ]', () => {
  const lanes = [lane(1, [11, 12, 13]), lane(2, [21]), lane(3, [31, 32, 33, 34])];
  const order = [1, 2, 3];
  it('moves to the next list at the same position, kept in range', () => {
    expect(laneStep(lanes, order, 12, 1)).toEqual({laneId: 2, index: 1});
    expect(laneStep(lanes, order, 13, 1)).toEqual({laneId: 2, index: 1});
    expect(laneStep(lanes, order, 11, 1)).toEqual({laneId: 2, index: 0});
    expect(laneStep(lanes, order, 21, 1)).toEqual({laneId: 3, index: 0});
  });
  it('moves to the previous list', () => {
    expect(laneStep(lanes, order, 33, -1)).toEqual({laneId: 2, index: 1});
    expect(laneStep(lanes, order, 21, -1)).toEqual({laneId: 1, index: 0});
  });
  it('does nothing at the first and last list', () => {
    expect(laneStep(lanes, order, 11, -1)).toBeNull();
    expect(laneStep(lanes, order, 34, 1)).toBeNull();
  });
  it('follows the order on screen (pinned lists first), not the saved order', () => {
    expect(laneStep(lanes, [3, 1, 2], 11, -1)).toEqual({laneId: 3, index: 0});
    expect(laneStep(lanes, [3, 1, 2], 31, 1)).toEqual({laneId: 1, index: 0});
    expect(laneStep(lanes, [3, 1, 2], 31, -1)).toBeNull();
  });
  it('skips lists that cannot take a card (archived, still being saved)', () => {
    const more = [lane(1, [11]), lane(-5, []), lane(2, [], {archived: true}), lane(3, [31])];
    expect(laneStep(more, [1, -5, 2, 3], 11, 1)).toEqual({laneId: 3, index: 0});
    expect(laneStep(more, [1, -5, 2, 3], 31, -1)).toEqual({laneId: 1, index: 0});
  });
  it('skips lists the person has folded', () => {
    const folded = (id: number) => id === 2;
    expect(laneStep(lanes, order, 12, 1, folded)).toEqual({laneId: 3, index: 1});
    expect(laneStep(lanes, order, 31, -1, folded)).toEqual({laneId: 1, index: 0});
    expect(laneStep(lanes, order, 11, 1, id => id !== 1)).toBeNull();
  });
  it('does nothing for a card that is not on the board or still being saved', () => {
    expect(laneStep(lanes, order, 99, 1)).toBeNull();
    expect(laneStep([lane(1, [-3]), lane(2, [])], [1, 2], -3, 1)).toBeNull();
  });
});

describe('reorderStep: Shift+Up and Shift+Down', () => {
  const lanes = [lane(1, [11, 12, 13, 14])];
  it('moves one place up or down', () => {
    expect(reorderStep(lanes, 12, -1)).toEqual({laneId: 1, index: 0});
    expect(reorderStep(lanes, 12, 1)).toEqual({laneId: 1, index: 2});
    expect(reorderStep(lanes, 13, 1)).toEqual({laneId: 1, index: 3});
  });
  it('does nothing at the top or the bottom', () => {
    expect(reorderStep(lanes, 11, -1)).toBeNull();
    expect(reorderStep(lanes, 14, 1)).toBeNull();
  });
  it('steps over cards the person cannot see (a filter, another swimlane row)', () => {
    const visible = (id: number) => id !== 12 && id !== 13;
    expect(reorderStep(lanes, 14, -1, visible)).toEqual({laneId: 1, index: 0});
    expect(reorderStep(lanes, 11, 1, visible)).toEqual({laneId: 1, index: 3});
    expect(reorderStep(lanes, 11, -1, visible)).toBeNull();
    expect(reorderStep(lanes, 14, 1, visible)).toBeNull();
  });
  it('does nothing for a card that is not on the board or still being saved', () => {
    expect(reorderStep(lanes, 99, 1)).toBeNull();
    expect(reorderStep([lane(1, [11, -2])], -2, -1)).toBeNull();
  });
});

describe('assignToggle: Space', () => {
  it('unassigns when I am on the card face', () => {
    expect(assignToggle([{id: 5}], 1, 5)).toBe('unassign');
  });
  it('assigns when the face lists every assignee and I am not one', () => {
    expect(assignToggle([], 0, 5)).toBe('assign');
    expect(assignToggle([{id: 1}, {id: 2}], 2, 5)).toBe('assign');
    expect(assignToggle(undefined, undefined, 5)).toBe('assign');
  });
  it('is unknown when the face shows only some assignees and not me', () => {
    expect(assignToggle([{id: 1}, {id: 2}, {id: 3}], 5, 9)).toBe('unknown');
  });
});

describe('isTyping and isControl', () => {
  it('knows text fields', () => {
    expect(isTyping({tagName: 'INPUT', type: 'text'})).toBe(true);
    expect(isTyping({tagName: 'INPUT', type: 'search'})).toBe(true);
    expect(isTyping({tagName: 'TEXTAREA'})).toBe(true);
    expect(isTyping({tagName: 'SELECT'})).toBe(true);
    expect(isTyping({tagName: 'DIV', isContentEditable: true})).toBe(true);
    expect(isTyping({tagName: 'INPUT', type: 'checkbox'})).toBe(false);
    expect(isTyping({tagName: 'BUTTON'})).toBe(false);
    expect(isTyping({tagName: 'LI'})).toBe(false);
    expect(isTyping(null)).toBe(false);
  });
  it('knows controls that Enter and Space press', () => {
    expect(isControl({tagName: 'BUTTON'})).toBe(true);
    expect(isControl({tagName: 'A', getAttribute: n => (n === 'href' ? '/x' : null)})).toBe(true);
    expect(isControl({tagName: 'INPUT', type: 'checkbox'})).toBe(true);
    expect(isControl({tagName: 'SUMMARY'})).toBe(true);
    expect(isControl({tagName: 'DIV', getAttribute: n => (n === 'role' ? 'button' : null)})).toBe(true);
    expect(isControl({tagName: 'LI', getAttribute: () => null})).toBe(false);
    expect(isControl({tagName: 'BODY'})).toBe(false);
    expect(isControl({tagName: 'DIALOG'})).toBe(false);
    expect(isControl(null)).toBe(false);
  });
});

describe('pickCard: which card on the board', () => {
  it('takes the focused card first', () => {
    expect(pickCard('focused', true, 'hovered')).toBe('focused');
    expect(pickCard('focused', false, 'hovered')).toBe('focused');
  });
  it('takes the hovered card only while the focus is nowhere in particular', () => {
    expect(pickCard(null, true, 'hovered')).toBe('hovered');
    expect(pickCard(null, false, 'hovered')).toBeNull();
    expect(pickCard(null, true, null)).toBeNull();
  });
});
