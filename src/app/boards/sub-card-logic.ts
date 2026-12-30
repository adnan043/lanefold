import type {CardT} from '../api';

/**
 * Sub-cards on the card face (docs/product/features/sub-cards.md): what the face shows, from the face extras the board
 * read and its deltas carry (`parentId`, `subTotal`, `subDone`). Pure, so the board, the swimlanes and the tests share it.
 */

/** The parent's progress over its open sub-cards, or null for a card with none. */
export function subCardProgress(card: CardT): {done: number; total: number; complete: boolean} | null {
  const total = card.subTotal ?? 0;
  if (total <= 0) return null;
  const done = Math.min(card.subDone ?? 0, total);
  return {done, total, complete: done === total};
}

/** True when the face has a sub-card badge or a parent mark to show (the meta row needs it). */
export const hasSubCardMeta = (card: CardT): boolean => subCardProgress(card) !== null || card.parentId != null;
