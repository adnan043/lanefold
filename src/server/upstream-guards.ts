import {createMiddleware} from 'hono/factory';

import {problem} from '../platform/guards';
import {hasUnstorableChars, invalid} from './validation';

/**
 * API-6 (audit 2026-12-03): two inputs that make MANAGED routes (src/platform/auth/, never edited here) answer 500.
 * Reported upstream (docs/audit/upstream-issues.md); until the template fixes them, these guards run in front of the
 * managed routes and answer what those routes would answer for any other bad input. Remove them once the template's
 * own checks hold (the upstream issue says how to tell).
 *
 *  - `/admin/users/:id[/…]` with an id past the database's integer range (2147483648): the managed `idOf` accepts any
 *    safe integer, so Postgres refuses the query (P2020 / 22003) → 500. Here: 404, as for any id with no user.
 *  - `PATCH /auth/me` with a name holding a NUL or a lone surrogate: Postgres refuses the text (P2039) → 500. Here: the
 *    same field error the site's own forms give (422). The body is read once; Hono keeps it for the managed validator.
 */
const INT4_MAX = 2_147_483_647;

export const adminUserIdGuard = createMiddleware(async (c, next) => {
  const raw = c.req.param('id');
  const n = raw === undefined ? Number.NaN : Number(raw);
  if (Number.isSafeInteger(n) && n > INT4_MAX) return c.json(problem('not_found', 'No such user.'), 404);
  await next();
});

export const ownNameGuard = createMiddleware(async (c, next) => {
  if (c.req.method === 'PATCH') {
    const body = await c.req.json().catch(() => null);
    const name = body && typeof body === 'object' && !Array.isArray(body) ? (body as {name?: unknown}).name : undefined;
    if (typeof name === 'string' && hasUnstorableChars(name)) {
      return invalid(c, {name: {code: 'invalid', message: 'Remove the invisible or broken characters and try again.'}});
    }
  }
  await next();
});
