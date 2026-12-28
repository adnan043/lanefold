import {createContext, useContext, useMemo, type ReactNode} from 'react';

import type {CardT} from '../api';
import {ageOf} from './card-aging';

/**
 * Card aging on the board (docs/product/features/card-covers-aging.md): the board screen says whether the board's
 * setting is on, which list is the last one (its cards never age) and the time to count from; each card reads it here,
 * so nothing is threaded through lists and swimlanes. Off (the default) everywhere else.
 */
type Aging = {enabled: boolean; lastLaneId: number | null; now: number};
const AgingContext = createContext<Aging>({enabled: false, lastLaneId: null, now: 0});

/** `now` is taken when the board's revision changes (any change on the board), so ages stay steady while you look. */
export function AgingProvider({enabled, lastLaneId, rev, children}: {enabled: boolean; lastLaneId: number | null; rev: string; children: ReactNode}) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const value = useMemo(() => ({enabled, lastLaneId, now: Date.now()}), [enabled, lastLaneId, rev]);
  return <AgingContext.Provider value={value}>{children}</AgingContext.Provider>;
}

/** This card's aging step (0 to 3) and how long it has been in its list. */
export function useCardAge(card: CardT) {
  const aging = useContext(AgingContext);
  return ageOf(card.laneEnteredAt, aging.now, {enabled: aging.enabled, done: card.completed, lastList: card.laneId === aging.lastLaneId});
}
