import {toBase64Url} from '../platform/auth/encoding';
import {getDb} from '../platform/db';

/**
 * OPS-3: the key of the email-suppression hashes (email-suppression.ts) and of the unsubscribe links
 * (mail/unsubscribe.ts). It used to be `JWT_SECRET`: rotating that secret emptied the suppression list (every stored
 * hash changed) and broke every link already sent. Now it is a random key kept in the Site Database (`app_secrets`),
 * made on first use with an insert-if-absent, so every isolate agrees on it and it never changes.
 *
 * The `JWT_SECRET`-keyed hashes and links made before this stay readable (dual lookup there, re-keyed on a hit).
 *
 * Read through `getDb()` (the request's client) until one read succeeds; then the 43-character string is all that is
 * kept in module memory. Never sent to the browser or logged.
 * `null` when the site has no Site Database (the senders then fall back to `JWT_SECRET`, as before).
 */
const NAME = 'email-links-v1';
/** The value once read: a plain string, never a pending promise (a Worker must not share one request's I/O with another). */
let known: string | null = null;

async function load(): Promise<string | null> {
  const db = getDb();
  if (!db) return null;
  const fresh = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  // ONE statement: insert ours if there is none, and answer whichever row is there.
  const rows = await db.$queryRaw<{value: string}[]>`
    WITH made AS (
      INSERT INTO app_secrets (name, value) VALUES (${NAME}, ${fresh}) ON CONFLICT (name) DO NOTHING RETURNING value
    )
    SELECT value FROM made UNION ALL SELECT value FROM app_secrets WHERE name = ${NAME}`;
  if (rows[0]?.value) return rows[0].value;
  // Another isolate's first insert committed after this statement's snapshot: it is there now.
  const again = await db.$queryRaw<{value: string}[]>`SELECT value FROM app_secrets WHERE name = ${NAME}`;
  if (!again[0]?.value) throw new Error('The email link key could not be read.');
  return again[0].value;
}

/** The key, or `null` when the site has no Site Database. Throws when the database does not answer (callers retry). */
export async function emailKey(): Promise<string | null> {
  if (known) return known;
  const value = await load();
  if (value) known = value;
  return value;
}

/** Tests only: forget the key read by this isolate. */
export function forgetEmailKeyForTests(): void {
  known = null;
}
