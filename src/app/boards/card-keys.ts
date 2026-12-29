import type {LaneT} from '../api';
import {findCard} from '../board-state';
import {letterOf} from '../shortcut-keys';

/**
 * Card-level keyboard shortcuts (docs/product/features/card-shortcuts.md), as pure rules: which key means what, when a
 * key is left alone, and where a move goes. No React, no DOM here (unit tested in tests/card-keys.test.ts); the board
 * screen's `CardKeys` (card-keys-host.tsx) reads the page and runs the command through the existing board actions.
 */

/** The slice of a key event the rules read (a real KeyboardEvent fits). */
export type KeyLike = {key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean; defaultPrevented: boolean};

/** E, L, M, D: open the card with that control pressed (the quick menu's way, quick-action.ts). */
export type CardQuick = 'title' | 'labels' | 'members' | 'dates';

export type CardCommand =
  | {kind: 'open'}
  | {kind: 'quick'; target: CardQuick}
  | {kind: 'assign'}
  | {kind: 'priority'; level: 1 | 2 | 3 | 4}
  | {kind: 'lane'; step: -1 | 1}
  | {kind: 'reorder'; step: -1 | 1};

const LETTERS: Record<string, CardQuick> = {e: 'title', l: 'labels', m: 'members', d: 'dates'};
/** The main row's digit keys by position (never the number pad: with Num Lock off it sends arrows and Home / End). */
const DIGIT_CODE = /^Digit([1-4])$/;

/**
 * The command a key press stands for, or null. Never with Ctrl, Cmd or Alt held (those chords belong to the browser,
 * the palette and the system), never on a held-down repeat. Shift only counts for Shift+Up / Shift+Down, and for a
 * digit a layout types with Shift (AZERTY).
 */
export function cardCommand(event: KeyLike): CardCommand | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return null;
  if (event.shiftKey) {
    if (event.key === 'ArrowUp') return {kind: 'reorder', step: -1};
    if (event.key === 'ArrowDown') return {kind: 'reorder', step: 1};
    const digit = /^[1-4]$/.test(event.key) ? Number(event.key) : 0;
    return digit ? {kind: 'priority', level: digit as 1 | 2 | 3 | 4} : null;
  }
  if (event.key === 'Enter') return {kind: 'open'};
  if (event.key === ' ' || event.code === 'Space') return {kind: 'assign'};
  // The digit typed (main row or number pad), or (a layout whose unshifted digit row types symbols, AZERTY) the digit
  // key's position. The position only counts for a key that types a character: never for Arrow, Home, Dead…
  const printable = event.key.length === 1;
  if (/^[0-9]$/.test(event.key)) {
    return /^[1-4]$/.test(event.key) ? {kind: 'priority', level: Number(event.key) as 1 | 2 | 3 | 4} : null;
  }
  const code = printable ? DIGIT_CODE.exec(event.code) : null;
  if (code) return {kind: 'priority', level: Number(code[1]) as 1 | 2 | 3 | 4};
  if (event.key === '[') return {kind: 'lane', step: -1};
  if (event.key === ']') return {kind: 'lane', step: 1};
  const quick = LETTERS[letterOf(event)];
  if (quick) return {kind: 'quick', target: quick};
  // A layout with another character where US has the brackets (German ü / +, French $): the key's position.
  if (printable && !/^[a-z]$/i.test(event.key)) {
    if (event.code === 'BracketLeft') return {kind: 'lane', step: -1};
    if (event.code === 'BracketRight') return {kind: 'lane', step: 1};
  }
  return null;
}

/** What the page looks like when the key arrives (read by the host from the DOM). */
export type CardKeyContext = {
  /** Single-key shortcuts are on (Settings > Appearance; WCAG 2.1.4). */
  enabled: boolean;
  /** The key went to a text field (input, textarea, select, editable text). */
  typing: boolean;
  /** A menu, popover or dialog is open (other than the card panel itself). */
  overlay: boolean;
  /** A card is being dragged. */
  dragging: boolean;
  /** Focus is on a button, link or other control that is not the card itself: Enter and Space press it. */
  onControl: boolean;
  /** The key arrived in the open card panel. */
  panel: boolean;
  /** The key finishes a "g then letter" chord (g m is My Day), so it is not a card key. */
  chord: boolean;
};

/** The command to run, or null when the key must be left alone. */
export function resolveCardKey(event: KeyLike, ctx: CardKeyContext): CardCommand | null {
  if (!ctx.enabled || event.defaultPrevented || ctx.typing || ctx.overlay || ctx.dragging || ctx.chord) return null;
  const command = cardCommand(event);
  if (!command) return null;
  if ((command.kind === 'open' || command.kind === 'assign') && ctx.onControl) return null;
  // In the panel the card is open already, and Space scrolls it (the focus is on the panel itself or on a control).
  if ((command.kind === 'open' || command.kind === 'assign') && ctx.panel) return null;
  return command;
}

/** Opening a card is reading; every other key changes the card. A viewer gets a short note instead. */
export function gateCommand(command: CardCommand, canWrite: boolean): 'run' | 'view-only' {
  return command.kind === 'open' || canWrite ? 'run' : 'view-only';
}

/** 1 to 4, highest first: the app's own priority values (card.priority.*). */
export const PRIORITY_BY_LEVEL = ['urgent', 'high', 'medium', 'low'] as const;

/** The priority a digit sets; the card's own number again clears it to none. */
export function priorityFor(current: string, level: 1 | 2 | 3 | 4): string {
  const value = PRIORITY_BY_LEVEL[level - 1]!;
  return current === value ? 'none' : value;
}

/** Where a move goes: the lane and the index `moveCard` expects (counted without the card). */
export type Place = {laneId: number; index: number};

const takesCards = (lane: LaneT | undefined): lane is LaneT => !!lane && !lane.archived && lane.id > 0;

/**
 * `[` / `]`: the previous / next list in the order on screen (`order`: lane ids, pinned lists first), skipping lists
 * that cannot take a card and lists the person has folded (`folded`: collapsed on screen). Same position as the quick
 * menu's Move starts with: the card's index, kept in range. Null at the first / last list, or for a card that is not on
 * the board or still being saved.
 */
export function laneStep(lanes: LaneT[], order: readonly number[], cardId: number, step: -1 | 1, folded: (laneId: number) => boolean = () => false): Place | null {
  if (cardId <= 0) return null;
  const at = findCard(lanes, cardId);
  if (!at) return null;
  const byId = new Map(lanes.map(l => [l.id, l]));
  const from = order.indexOf(at.laneId);
  if (from < 0) return null;
  for (let i = from + step; i >= 0 && i < order.length; i += step) {
    const lane = byId.get(order[i]!);
    if (takesCards(lane) && !folded(lane.id)) return {laneId: lane.id, index: Math.min(at.index, lane.cards.length)};
  }
  return null;
}

/**
 * Shift+Up / Shift+Down: one place up or down in its list, past the next card the person can SEE (`visible`: a filter
 * or a swimlane row hides some). Null at the top / bottom, or for a card that is not on the board or still being saved.
 */
export function reorderStep(lanes: LaneT[], cardId: number, step: -1 | 1, visible: (id: number) => boolean = () => true): Place | null {
  if (cardId <= 0) return null;
  const at = findCard(lanes, cardId);
  if (!at) return null;
  const cards = lanes.find(l => l.id === at.laneId)!.cards;
  for (let i = at.index + step; i >= 0 && i < cards.length; i += step) {
    if (!visible(cards[i]!.id)) continue;
    // Up: take that card's place (it shifts down). Down: right after it, which (counted without the card) is index i.
    return {laneId: at.laneId, index: i};
  }
  return null;
}

/**
 * Space: am I on the card? The board's card face lists the first few assignees only (`memberCount` is the total), so
 * a card with more people than it shows, me not among them, is 'unknown' (the host then reads the card).
 */
export function assignToggle(members: readonly {id: number}[] | undefined, memberCount: number | undefined, me: number): 'assign' | 'unassign' | 'unknown' {
  const shown = members ?? [];
  if (shown.some(m => m.id === me)) return 'unassign';
  return (memberCount ?? shown.length) > shown.length ? 'unknown' : 'assign';
}

/** The slice of an element the field checks read (a real Element fits). */
export type ElementLike = {tagName?: string; isContentEditable?: boolean; type?: string; getAttribute?: (name: string) => string | null};

const NOT_TEXT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'color', 'file', 'range']);

/** A text field: typing there is text, never a shortcut. A checkbox or a button is not typing. */
export function isTyping(target: ElementLike | null): boolean {
  if (!target?.tagName) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === 'INPUT') return !NOT_TEXT.has((target.type ?? 'text').toLowerCase());
  return target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
}

const CONTROL_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'tab', 'gridcell', 'combobox', 'slider']);

/** A control Enter or Space already presses (a button, a link, a tick box…): those keys stay its own. */
export function isControl(target: ElementLike | null): boolean {
  if (!target?.tagName) return false;
  const tag = target.tagName;
  if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'SUMMARY') return true;
  if (tag === 'A') return target.getAttribute?.('href') != null;
  if (target.isContentEditable) return true;
  const role = target.getAttribute?.('role');
  return role != null && CONTROL_ROLES.has(role);
}

/**
 * Which card a key acts on, on the board: the card holding the focus; else the card under the pointer, but only while
 * the focus is nowhere in particular (the page, the board itself). Focus on another control (a list header, a button
 * in the board's header) means the keys are not meant for the card the pointer happens to rest on.
 */
export function pickCard<T>(focused: T | null, focusIsNeutral: boolean, hovered: T | null): T | null {
  return focused ?? (focusIsNeutral ? hovered : null);
}
