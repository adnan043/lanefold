import {createContext, useContext, type ReactNode} from 'react';

/**
 * Voting on cards (docs/product/features/card-voting.md): the board screen says whether the board's Voting setting is
 * on; each card face reads it here (its vote badge shows only then), so nothing is threaded through lists and swimlanes.
 * Off everywhere else.
 */
const VotingContext = createContext(false);

export function VotingProvider({enabled, children}: {enabled: boolean; children: ReactNode}) {
  return <VotingContext.Provider value={enabled}>{children}</VotingContext.Provider>;
}

/** True while the board's Voting is on. */
export const useVotingOn = () => useContext(VotingContext);
