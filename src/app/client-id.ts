/**
 * A random key for one write the user may retry (a chat message, a card comment): the server stores it once, so a
 * retry after a lost answer never makes a second copy. 32 URL-safe characters.
 */
export const newClientId = () =>
  crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`.padEnd(8, '0');

/** The key for sending `body`: the previous attempt's key when the text is the same (a retry), else a new one. */
export const keyForSend = (previous: {body: string; id: string} | null, body: string): {body: string; id: string} =>
  previous && previous.body === body ? previous : {body, id: newClientId()};
