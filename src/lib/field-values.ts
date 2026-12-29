/**
 * Rules shared by the field-value route (src/server/routes/card-fields.ts) and the card panel, so both say the same
 * thing (docs/product/features/custom-field-types.md).
 */
export const FIELD_VALUE_LIMITS = {
  /** A multi-select field holds at most this many options per card. */
  multiPerCard: 10,
  /** A URL field's link, after normalising. */
  urlMax: 2048,
} as const;

/** A person field's value as the server sends it: a name only, never an email; `former` = can no longer see the board (no name). */
export type FieldPersonValue = {id: number; name: string; former: boolean};
/** Any custom field value as the server sends it (src/server/field-shapes.ts valueMap): text, number, date, checkbox,
 * dropdown (option id), multi (option ids), url (the link), person. No key = no value. */
export type AnyFieldValue = string | number | boolean | number[] | FieldPersonValue;

/**
 * A URL field's link, normalised (`URL.href`), or null when it is not one: only `http:` and `https:` (never
 * `javascript:`, `data:`, `file:`…), no user name or password in it, at most `urlMax` characters. Never fetched.
 */
export function parseFieldUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > FIELD_VALUE_LIMITS.urlMax) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) return null;
  return url.href.length <= FIELD_VALUE_LIMITS.urlMax ? url.href : null;
}

/** How a link reads on a card: host and path, no `www.`, no trailing slash, at most 40 characters. */
export function shortUrl(href: string, max = 40): string {
  let text: string;
  try {
    const url = new URL(href);
    text = `${url.hostname.replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    text = href;
  }
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A multi-select value as sent: unique positive option ids, at most `multiPerCard`; null when it is not that. */
export function multiIds(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length > FIELD_VALUE_LIMITS.multiPerCard) return null;
  if (!value.every(id => Number.isSafeInteger(id) && (id as number) > 0)) return null;
  return new Set(value).size === value.length ? (value as number[]) : null;
}
