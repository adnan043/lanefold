import {Hono} from 'hono';

import {requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {OWNER_PROBLEMS, type OwnerProblem} from '../mail/deliver';
import {PERMISSIONS} from '../permissions';

/**
 * The owner's email notice on the /dashboard overview (docs/product/features/platform-email.md).
 *
 *   GET /site-api/email/setup   {problem, at}   site owners (`site:maintenance:manage`): the last problem the platform's
 *                                               email answered for one of the app's emails, or null when none is open
 *
 * The jobs that send (src/server/mail/deliver.ts `EmailHealth`) save it on `app_settings` and clear it after an email
 * goes again. Never an address, never the platform's own code or message: the screen turns the problem into words.
 * One indexed read of a single row, on an admin screen only: not cached (it must disappear as soon as email works).
 */
export const emailSetupRoutes = new Hono().get(
  '/email/setup',
  withViewer,
  requireAuth,
  requirePermission(PERMISSIONS.MAINTENANCE_MANAGE),
  withDb,
  async c => {
    c.header('Cache-Control', 'private, no-store');
    const row = await c.var.db.appSettings.findUnique({where: {id: 1}, select: {emailProblem: true, emailProblemAt: true}});
    const problem = (OWNER_PROBLEMS as readonly string[]).includes(row?.emailProblem ?? '') ? (row!.emailProblem as OwnerProblem) : null;
    return c.json({problem, at: problem ? (row!.emailProblemAt?.toISOString() ?? null) : null});
  },
);
