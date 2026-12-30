import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import {sendJob} from '../../platform/background';
import {config} from '../../platform/config';
import {storageUsage} from '../../platform/files';
import {problem, requireAuth, requireVerified, withDb, withViewer} from '../../platform/guards';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {getEntitlements} from '../entitlements';
import {fileUrl} from '../files';
import {idOf, invalid, objectOf, textField} from '../validation';
import {EMAIL_PENDING, EXPORT_RULES, STORAGE_OFF, WORKSPACE_EXPORT_LIST, type ExportPayload} from '../workspace-export';
import {notFound, requireWorkspaceRole} from '../workspaces';

/**
 * Workspace export (roadmap item 18, docs/product/features/import-export.md). Team plan (D6, `features.workspaceExport`);
 * a workspace's owners and admins only (as Settings › Webhooks and the audit log). Mounted ONCE at `/` in `app.ts`.
 *
 *   GET  /workspaces/:id/export                        {available, upgradeAvailable, max, today, running, latest}
 *   POST /workspaces/:id/export                        {confirmName} (the workspace's name, typed) queues the `workspace-export` job          202 {export}
 *   GET  /workspaces/:id/export/:exportId/download     the requester only: 302 to a 5-minute signed link
 *
 * Guards in order: sign-in, a confirmed email (the start), membership (not a member, another workspace: 404), admin or owner (403), then on the start:
 * the demo admin (403, D11), the plan (403 `plan_feature`), the typed name (422), storage (503 `export_unavailable`), one at a time (409, the
 * partial unique index decides), 3 a day per workspace (429). Allowed while the workspace is read-only: getting the
 * data out is never blocked (REQ-8). The file id never leaves the server; the link is made per download.
 */

const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const LATEST_SELECT = {
  id: true, status: true, sizeBytes: true, boards: true, cards: true, truncated: true, error: true, emailProblem: true,
  createdAt: true, finishedAt: true, expiresAt: true,
} as const;

type LatestRow = {
  id: number; status: string; sizeBytes: number; boards: number; cards: number; truncated: boolean; error: string | null; emailProblem: string | null;
  createdAt: Date; finishedAt: Date | null; expiresAt: Date | null;
};

const shape = (r: LatestRow, now: number) => ({
  id: r.id,
  status: r.status === 'ready' && r.expiresAt && r.expiresAt.getTime() <= now ? 'expired' : r.status,
  sizeBytes: r.sizeBytes,
  boards: r.boards,
  cards: r.cards,
  truncated: r.truncated,
  error: r.error,
  emailProblem: r.emailProblem === EMAIL_PENDING ? null : r.emailProblem,
  createdAt: r.createdAt.toISOString(),
  finishedAt: r.finishedAt?.toISOString() ?? null,
  expiresAt: r.expiresAt?.toISOString() ?? null,
});

const unavailable = (c: {json: (b: unknown, s: 503) => Response}) =>
  c.json(problem('export_unavailable', 'Exports need file storage. The site owner adds it on the dashboard\'s Storage page.'), 503);

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** Storage is set up for this app (one platform call). Unreachable or another answer: let the job find out. */
async function storageReady(url: string): Promise<boolean> {
  if (!config.siteKey) return false;
  try {
    const usage = await storageUsage(url);
    return usage.ok || !STORAGE_OFF.has(usage.code);
  } catch {
    return false;
  }
}

const startBody = validator('json', (value, c) => {
  const name = textField(objectOf(value)?.confirmName, 1, 80);
  return name.ok ? {confirmName: name.value} : invalid(c, {confirmName: name.error});
});

export const workspaceExportRoutes = new Hono()
  .use('/workspaces/:id/export', noStore)
  .use('/workspaces/:id/export/*', noStore)

  .get('/workspaces/:id/export', withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId, viewer} = c.var;
    const since = new Date(Date.now() - 86_400_000);
    // Three bounded reads side by side (index (workspace_id, created_at)): the plan, today's exports, the viewer's newest.
    const [ent, today, latest] = await Promise.all([
      getEntitlements(db, workspaceId),
      db.workspaceExport.findMany({where: {workspaceId, createdAt: {gt: since}}, orderBy: {createdAt: 'desc'}, take: 10, select: {status: true}}),
      db.workspaceExport.findFirst({where: {workspaceId, requestedBy: viewer.id!}, orderBy: {createdAt: 'desc'}, select: LATEST_SELECT}),
    ]);
    if (!ent) return notFound(c);
    return c.json({
      available: ent.features.workspaceExport,
      upgradeAvailable: ent.upgradeAvailable,
      max: EXPORT_RULES.perDay,
      keepDays: EXPORT_RULES.keepDays,
      today: today.length,
      running: today.some(r => r.status === 'queued' || r.status === 'running'),
      latest: latest ? shape(latest, Date.now()) : null,
    });
  })

  .post('/workspaces/:id/export', startBody, withViewer, requireAuth, requireVerified, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId, viewer} = c.var;
    if (await isDemoViewer(c)) return refuseDemo(c);
    const [ent, ws] = await Promise.all([getEntitlements(db, workspaceId), db.workspace.findUnique({where: {id: workspaceId}, select: {name: true}})]);
    if (!ent || !ws) return notFound(c);
    if (!ent.features.workspaceExport) {
      return c.json({...problem('plan_feature', 'Workspace export is part of the Team plan. Upgrade the plan to use it.'), upgradeAvailable: ent.upgradeAvailable}, 403);
    }
    // A whole workspace leaves in one file: a dangerous action needs the name typed (docs/agent/security.md A07).
    if (c.req.valid('json').confirmName.trim() !== ws.name.trim()) return invalid(c, {confirmName: {code: 'invalid', message: 'Type the workspace name exactly to confirm.'}});
    if (!(await storageReady(c.req.url))) return unavailable(c);
    const now = new Date();
    const since = new Date(now.getTime() - 86_400_000);
    const stale = new Date(now.getTime() - EXPORT_RULES.staleMinutes * 60_000);
    let row: LatestRow | 'running' | 'daily';
    try {
      row = await db.$transaction(async tx => {
        // A queued or running export whose job was lost long ago no longer blocks a new one.
        await tx.workspaceExport.updateMany({where: {workspaceId, status: {in: ['queued', 'running']}, createdAt: {lt: stale}}, data: {status: 'failed', error: 'timeout', finishedAt: now}});
        const recent = await tx.workspaceExport.findMany({where: {workspaceId, createdAt: {gt: since}}, select: {status: true}, take: 10});
        if (recent.some(r => r.status === 'queued' || r.status === 'running')) return 'running' as const;
        if (recent.length >= EXPORT_RULES.perDay) return 'daily' as const;
        // The partial unique index refuses a second active row from a parallel start.
        return tx.workspaceExport.create({data: {workspaceId, requestedBy: viewer.id!}, select: LATEST_SELECT});
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      row = 'running';
    }
    if (row === 'running') return c.json(problem('export_running', 'An export of this workspace is already being made. Try again when it is done.'), 409);
    if (row === 'daily') {
      c.header('Retry-After', '3600');
      return c.json(problem('export_daily_limit', `A workspace can be exported ${EXPORT_RULES.perDay} times a day. Try again tomorrow.`), 429);
    }
    try {
      await sendJob(c.req.url, WORKSPACE_EXPORT_LIST, {e: row.id} satisfies ExportPayload, {key: `workspace-export-${row.id}`, label: `Workspace export #${row.id}`});
    } catch (error) {
      console.warn(`[workspace-export] job for export ${row.id} not sent: ${(error as Error).message}`);
      await db.workspaceExport.updateMany({where: {id: row.id, status: 'queued'}, data: {status: 'failed', error: 'job_rejected', finishedAt: new Date()}});
      return unavailable(c);
    }
    await audit(db, {actorUserId: viewer.id, action: 'workspace.export_started', target: ['workspace', workspaceId], meta: {exportId: row.id}});
    // The job may already have run (locally it runs at once): answer the row as it is now.
    const fresh = await db.workspaceExport.findFirst({where: {id: row.id, workspaceId}, select: LATEST_SELECT});
    return c.json({export: shape(fresh ?? row, Date.now())}, 202);
  })

  .get('/workspaces/:id/export/:exportId/download', withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId, viewer} = c.var;
    const exportId = idOf(c.req.param('exportId'));
    if (!exportId) return notFound(c, 'export');
    // The workspace AND the requester are in the where: another admin's export, or another workspace's, is "not found".
    const row = await db.workspaceExport.findFirst({
      where: {id: exportId, workspaceId, requestedBy: viewer.id!, status: 'ready', expiresAt: {gt: new Date()}, fileId: {not: null}},
      select: {fileId: true},
    });
    if (!row?.fileId) return notFound(c, 'export');
    const link = await fileUrl(c.req.url, row.fileId, {expiresIn: 300, download: true});
    if (!link.ok) return unavailable(c);
    return c.redirect(link.data.url, 302);
  });
