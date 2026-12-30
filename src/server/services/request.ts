import type {Context} from 'hono';

import type {PrismaClient} from '../../generated/prisma/client';
import type {Viewer} from '../../platform/types';

/**
 * The request a service runs in: any Site API route after `withViewer → requireAuth → withDb`, the website's
 * (`src/server/routes/`) or the token clients' (`src/server/mobile/`). A service reads the signed-in person
 * (`c.var.viewer`), the request's database (`c.var.db`), and uses the request for its answer and for the work it
 * leaves for after the answer (`afterResponse`, webhooks, Flows, realtime). The caller validated the input; the service
 * decides access itself, every time, exactly as the website's route did before it moved here.
 */
export type SiteEnv = {Variables: {viewer: Viewer; db: PrismaClient}};
export type SiteReq = Context<SiteEnv, any, any>;
