/** The `/chat` route's search: `?c=<conversation id>` (a positive integer) or nothing. One parser for the route and the screen. */
export type ChatSearch = {c?: number};

export function parseChatSearch(search: Record<string, unknown>): ChatSearch {
  const c = Number(search.c);
  return Number.isSafeInteger(c) && c > 0 ? {c} : {};
}

/** The search for a link or `navigate()` to one conversation (or the list, with no id). */
export const chatSearch = (c?: number): ChatSearch => (c === undefined ? {} : {c});
