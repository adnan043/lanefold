import type {Context} from 'hono';

import {getAccess} from '../platform/auth';
import {forbidden} from '../platform/guards';

/**
 * The store preview's read-only demo admin (`prisma/demo-login.sql`, docs/agent/store-apps.md "Make every write refuse
 * the demo role"): a write that only needs "signed in" plus board access refuses it here (ROADMAP D11). The role's slug
 * is the one `npm run platform -- demo-login` writes; a real install never has it.
 */
export const DEMO_ROLE_SLUG = 'demo-read-only';

/** True when the signed-in viewer holds the demo role. Reads the request's access once (`getAccess` is per request). */
export async function isDemoViewer(c: Context): Promise<boolean> {
  const {roles} = await getAccess(c.req.raw);
  return roles.includes(DEMO_ROLE_SLUG);
}

/** The 403 the demo admin gets on a write (the platform's standard `forbidden` answer). */
export const refuseDemo = (c: Context) => forbidden(c);
