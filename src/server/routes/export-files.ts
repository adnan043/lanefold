import {Hono, type Context} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {readableBoardSql} from '../card-links';
import {getEntitlements} from '../entitlements';
import {fileUrl} from '../files';
import {softCheck} from '../soft-limit';
import {idOf, invalid, objectOf} from '../validation';
import {notFound, requireWorkspaceRole} from '../workspaces';

/**
 * "Download with files" (roadmap item 20, docs/product/features/import-export-files.md): the browser builds a ZIP of a
 * finished workspace export and its attachment files. Mounted ONCE at `/` in `app.ts`. No bytes pass through here.
 *
 *   GET  /workspaces/:id/export/:exportId/link          {url}: a 5-minute link to the export's JSON file
 *   POST /workspaces/:id/export/:exportId/file-links    {ids: 1..20 attachment ids} → {links: [{id, url}], missing: [id]}
 *
 * Who: the export's requester, a workspace owner or admin (as the export's download), on a plan with
 * `features.workspaceExport` (Team), while the export is ready and not expired. Each file must be a ready file
 * attachment of THIS workspace on a board the requester can read now (`readableBoardSql`: the same rules as opening the
 * board); anything else is `missing`, never a link. A JSON answer, not a redirect: in the editor Preview the session
 * travels in a header (`siteFetch`) that must never follow a redirect to the storage host; the browser fetches the
 * link with no credentials. Links are short (the JSON 5 minutes, a file 10) and only ever in the answer: never saved,
 * logged or written into the ZIP.
 */

const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const LINK_REQUESTS_PER_HOUR = 300;
const IDS_PER_REQUEST = 20;
const FILE_LINK_SECONDS = 600;

const idsBody = validator('json', (value, c) => {
  const ids = objectOf(value)?.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > IDS_PER_REQUEST || !ids.every(i => typeof i === 'number' && Number.isSafeInteger(i) && i > 0 && i <= 2_147_483_647)) {
    return invalid(c, {ids: {code: 'invalid', message: `Ask for 1 to ${IDS_PER_REQUEST} files at a time.`}});
  }
  return {ids: [...new Set(ids as number[])]};
});

/** The requester's own ready export of this workspace, on a plan that has the export; or the refusal to send. */
async function readyExport(c: Context, db: PrismaClient, workspaceId: number, userId: number): Promise<{fileId: string} | Response> {
  const exportId = idOf(c.req.param('exportId'));
  if (!exportId) return notFound(c, 'export');
  const [ent, row, limit] = await Promise.all([
    getEntitlements(db, workspaceId),
    // The workspace AND the requester are in the where: another admin's export, or another workspace's, is "not found".
    db.workspaceExport.findFirst({
      where: {id: exportId, workspaceId, requestedBy: userId, status: 'ready', expiresAt: {gt: new Date()}, fileId: {not: null}},
      select: {fileId: true},
    }),
    softCheck(userId, 'export-links', LINK_REQUESTS_PER_HOUR, 3600),
  ]);
  if (!ent) return notFound(c);
  if (!ent.features.workspaceExport) return c.json(problem('plan_feature', 'Workspace export is part of the Team plan. Upgrade the plan to use it.'), 403);
  if (!row?.fileId) return notFound(c, 'export');
  if (limit.limited) {
    c.header('Retry-After', '600');
    return c.json(problem('rate_limited', 'You downloaded many files in the last hour. Try again later.'), 429);
  }
  await limit.record();
  return {fileId: row.fileId};
}

const unavailable = (c: Context) => c.json(problem('export_unavailable', "Exports need file storage. The site owner adds it on the dashboard's Storage page."), 503);

export const exportFileRoutes = new Hono()
  .use('/workspaces/:id/export/:exportId/link', noStore)
  .use('/workspaces/:id/export/:exportId/file-links', noStore)

  .get('/workspaces/:id/export/:exportId/link', withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const ready = await readyExport(c, c.var.db, c.var.workspaceId, c.var.viewer.id!);
    if (ready instanceof Response) return ready;
    const link = await fileUrl(c.req.url, ready.fileId, {expiresIn: 300, download: true});
    if (!link.ok) return unavailable(c);
    return c.json({url: link.data.url});
  })

  .post('/workspaces/:id/export/:exportId/file-links', idsBody, withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId, viewer} = c.var;
    const ready = await readyExport(c, db, workspaceId, viewer.id!);
    if (ready instanceof Response) return ready;
    const {ids} = c.req.valid('json');
    // ONE query: the files among `ids` that are ready, of this workspace, on a live card of a board the requester can
    // read (never another person's Inbox: the export has none).
    const rows = await db.$queryRaw<{id: number; file_id: string}[]>`
      SELECT a.id, a.file_id FROM attachments a
      JOIN cards c ON c.id = a.card_id AND c.workspace_id = ${workspaceId}
      JOIN boards sb ON sb.id = c.board_id AND sb.workspace_id = ${workspaceId}
      WHERE a.workspace_id = ${workspaceId} AND a.id IN (${Prisma.join(ids)}) AND a.ready AND a.file_id IS NOT NULL
        AND sb.inbox_of IS NULL AND ${readableBoardSql(viewer.id!)}
      LIMIT ${IDS_PER_REQUEST}`;
    const made = await Promise.all(rows.map(async r => ({id: r.id, link: await fileUrl(c.req.url, r.file_id, {expiresIn: FILE_LINK_SECONDS, download: true})})));
    const links = made.flatMap(m => (m.link.ok ? [{id: m.id, url: m.link.data.url}] : []));
    if (rows.length && !links.length) return unavailable(c);
    const found = new Set(links.map(l => l.id));
    return c.json({links, missing: ids.filter(i => !found.has(i))});
  });
