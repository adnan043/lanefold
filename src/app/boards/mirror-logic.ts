import type {MirrorT} from '../api';
import {byPosition} from '../board-state';

/**
 * Mirrors on the Board view (docs/product/features/card-links.md), pure: which list shows which mirror, and what a
 * "Move up / Move down / Move to list" asks the server. A mirror moves on its own board only; its card never moves.
 */

const NONE: MirrorT[] = [];

/** The mirrors of each list, in their own order (position, then id). One array per list, stable while `mirrors` is. */
export function mirrorsByLane(mirrors: MirrorT[] | undefined): Map<number, MirrorT[]> {
  const out = new Map<number, MirrorT[]>();
  for (const m of mirrors ?? NONE) {
    const list = out.get(m.laneId);
    if (list) list.push(m);
    else out.set(m.laneId, [m]);
  }
  for (const list of out.values()) list.sort(byPosition);
  return out;
}

/** The body of `POST /mirrors/:id/move` for one step up or down within its list, or null when it can't go further. */
export function stepBody(inLane: MirrorT[], id: number, dir: 'up' | 'down'): {laneId: number; afterId: number | null} | null {
  const i = inLane.findIndex(m => m.id === id);
  if (i < 0) return null;
  const laneId = inLane[i]!.laneId;
  if (dir === 'up') {
    if (i === 0) return null;
    return {laneId, afterId: i >= 2 ? inLane[i - 2]!.id : null};
  }
  if (i === inLane.length - 1) return null;
  return {laneId, afterId: inLane[i + 1]!.id};
}

/** The board's mirrors with one moved (the server's answer: its list and new key). */
export function placeMirror(mirrors: MirrorT[] | undefined, id: number, laneId: number, position: string): MirrorT[] | undefined {
  return mirrors?.map(m => (m.id === id ? {...m, laneId, position} : m));
}

/** The board's mirrors without one (removed). */
export const dropMirror = (mirrors: MirrorT[] | undefined, id: number): MirrorT[] | undefined => mirrors?.filter(m => m.id !== id);

/** Shown under the board filter: a mirror whose card matches it; a card you can't open never matches a filter. */
export function mirrorsShown(inLane: MirrorT[], match: ((card: NonNullable<MirrorT['source']>['card']) => boolean) | null | undefined): MirrorT[] {
  if (!match) return inLane;
  return inLane.filter(m => m.source !== null && match(m.source.card));
}
