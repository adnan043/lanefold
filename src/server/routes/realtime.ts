import {Hono} from 'hono';

import {formCsrf, problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {connectionToken} from '../../platform/realtime';
import {userChannel, workspaceGrant} from '../../lib/live-channels';
import {realtimeAnswered} from '../live';

/**
 * PERF-1: the realtime token (docs/agent/realtime.md "The token route"). The browser helper
 * (`src/platform/realtime-client.ts`) posts here with a plain same-origin `fetch` and no CSRF header, so this app is
 * mounted in app.ts AFTER `sameOrigin` and BEFORE `csrf`, with `formCsrf`. It writes nothing.
 * KNOWN TEMPLATE DEFECT (QA-2026-12-22 bug 1, docs/audit/upstream-issues.md Issue 6): `formCsrf` accepts
 * `Sec-Fetch-Site: same-origin` only for FORM posts, and the helper's POST has no body and no CSRF header, so this route
 * answers 403 `csrf_failed` to it and the app polls instead of going live. The owner chose (2026-12-22) to keep the guard
 * and wait for the template's fix; do not remove or replace `formCsrf` here without asking.
 *
 *   POST /realtime/token   {token} for the signed-in person; 404 `realtime_off` while the owner has not turned
 *                          Realtime on (Plugins → Realtime): the app then keeps polling
 *
 * What it grants (src/lib/live-channels.ts), read in ONE query: the person's own channel, and per live workspace they
 * are a member of its members' channels (`private-ws.<id>.open.*`), or all of its channels for its owners and admins
 * (`private-ws.<id>.*`, which adds the private boards they see by their role). Guests get only their own channel: the
 * boards they are seated on are published to it. A short token (15 minutes), so someone removed from a workspace
 * stops hearing its hints soon; the hints carry ids and counters only, and every re-fetch checks access again.
 */

/** Token life. The helper asks for a new one at 80 % of it. */
export const TOKEN_TTL_SECONDS = 15 * 60;
/** Workspaces one token covers (most recently joined first); one channel stays for the person's own. */
export const MAX_WORKSPACE_GRANTS = 98;

export const realtimeRoutes = new Hono().post('/realtime/token', formCsrf, withViewer, requireAuth, withDb, async c => {
  c.header('Cache-Control', 'private, no-store');
  const me = c.var.viewer.id!;
  const memberships = await c.var.db.workspaceMember.findMany({
    where: {userId: me, workspace: {archivedAt: null}},
    select: {workspaceId: true, role: true},
    orderBy: {createdAt: 'desc'},
    take: MAX_WORKSPACE_GRANTS,
  });
  const res = await connectionToken(c.req.url, {
    sub: String(me),
    ttlSeconds: TOKEN_TTL_SECONDS,
    channels: [userChannel(me), ...memberships.map(m => workspaceGrant(m.workspaceId, m.role))],
  });
  if (!res.ok) {
    if (res.problem === 'not_enabled') {
      realtimeAnswered(false);
      return c.json(problem('realtime_off', 'Live updates are not turned on for this site.'), 404);
    }
    console.warn(`[live] connection grant refused: ${res.problem} ${res.code}`);
    return c.json(problem('realtime_unavailable', 'Live updates are not available right now.'), 503);
  }
  if (!res.test) realtimeAnswered(true);
  return c.json({token: res.token});
});
