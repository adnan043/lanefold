/** The invite text the server renders once, for the inviter's own mail app (the app never emails invites). */
export type InviteMessage = {subject: string; text: string};

/**
 * Pure: a `mailto:` link that opens the inviter's own mail app with the address, subject and message filled in
 * (RFC 6068). Every part is percent-encoded, so an address or text with `?`, `&` or `#` cannot add a field (no `bcc=`
 * smuggled in through the address); line breaks are sent as CRLF. No address: `mailto:?subject=…`.
 */
export function mailtoHref(to: string, message: InviteMessage): string {
  const enc = (value: string) => encodeURIComponent(value.replace(/\r?\n/g, '\r\n'));
  // `@` is left as it is: some mail apps do not decode `%40` in the address part.
  const address = to.trim() ? encodeURIComponent(to.trim()).replace(/%40/g, '@') : '';
  return `mailto:${address}?subject=${enc(message.subject)}&body=${enc(message.text)}`;
}
