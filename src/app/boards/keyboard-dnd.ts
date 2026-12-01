import type {LaneT} from '../api';

/**
 * Keyboard drag and drop of a card (Space lifts, arrows move, Space drops), as plain logic over the lanes the
 * person sees. Geometry alone (dnd-kit's `sortableKeyboardCoordinates` + a pointer collision) never left the
 * lane and reordered by accident, so the next slot is worked out from the board model instead:
 * - ArrowUp / ArrowDown: the previous / next VISIBLE card of the same lane (dropped there, arrayMove rules);
 * - ArrowLeft / ArrowRight: the lane drawn to that side (by its x on screen, so RTL and pinned lanes just work),
 *   at the same visible position, or at its end when it is shorter.
 * Pure (tests/keyboard-dnd.test.ts); `canvas.tsx` turns a slot into dnd-kit coordinates.
 */
export type KeyboardSlot =
  /** Stay in the lane and sit where this card is (`cardId` may be the held card itself: back home). */
  | {kind: 'reorder'; cardId: number}
  /** Into another lane at `index` (counted without the held card); `anchorCardId` is the card it lands before, if any. */
  | {kind: 'lane'; laneId: number; index: number; anchorCardId: number | null};

export type KeyboardSlotInput = {
  code: string;
  lanes: LaneT[];
  /** The held card. */
  cardId: number;
  /** The card it currently hovers in its own lane (null: its own place). */
  overCardId: number | null;
  /** Lane ids in the order drawn on screen, left to right. */
  laneOrder: number[];
  /** Is this card drawn (not hidden by a filter, not in a collapsed lane)? */
  visible: (cardId: number) => boolean;
};

export function keyboardSlot({code, lanes, cardId, overCardId, laneOrder, visible}: KeyboardSlotInput): KeyboardSlot | null {
  const lane = lanes.find(l => l.cards.some(c => c.id === cardId));
  if (!lane) return null;
  const shown = lane.cards.filter(c => c.id === cardId || visible(c.id));
  const self = shown.findIndex(c => c.id === cardId);
  const overIndex = overCardId === null ? -1 : shown.findIndex(c => c.id === overCardId);
  const at = overIndex >= 0 ? overIndex : self;

  if (code === 'ArrowDown' || code === 'ArrowUp') {
    const next = shown[at + (code === 'ArrowDown' ? 1 : -1)];
    return next ? {kind: 'reorder', cardId: next.id} : null;
  }
  if (code !== 'ArrowLeft' && code !== 'ArrowRight') return null;
  const here = laneOrder.indexOf(lane.id);
  if (here < 0) return null;
  const targetId = laneOrder[here + (code === 'ArrowRight' ? 1 : -1)];
  const target = targetId === undefined ? undefined : lanes.find(l => l.id === targetId);
  if (!target) return null;
  // `at` counts the held card's own lane; in the target lane the same visible position (or its end).
  const targetShown = target.cards.filter(c => visible(c.id));
  const anchor = targetShown[at];
  if (!anchor) return {kind: 'lane', laneId: target.id, index: target.cards.length, anchorCardId: null};
  return {kind: 'lane', laneId: target.id, index: target.cards.findIndex(c => c.id === anchor.id), anchorCardId: anchor.id};
}
