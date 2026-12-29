import {MIN_TERM_LENGTH, type ParsedQuery} from '../../lib/search-query';

/**
 * What the Ctrl K palette shows from the server. A query the grammar refuses is never sent, and the results of the
 * query before it (kept by React Query while the new one is disabled) are dropped at once: the palette says the
 * search can't run instead. While a corrected query is still resting, nothing stale shows either.
 */
export function paletteSearch<T>(typed: ParsedQuery, rested: ParsedQuery, data: T | undefined): {refused: boolean; found: T | undefined} {
  const refused = typed.problem !== null;
  const searchable = !refused && rested.problem === null && typed.text.length >= MIN_TERM_LENGTH;
  return {refused, found: searchable ? data : undefined};
}

/** The search screen's pages as one list, each card once (a card can never be listed twice, whatever the pages say). */
export function uniqueCards<C extends {id: number}>(pages: {cards: C[]}[] | undefined): C[] {
  const seen = new Set<number>();
  const out: C[] = [];
  for (const page of pages ?? []) {
    for (const card of page.cards) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      out.push(card);
    }
  }
  return out;
}
