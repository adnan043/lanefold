import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {audit} from '../../platform/auth';
import {config} from '../../platform/config';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {checkWebhookUrl, hostOf} from '../../lib/webhook-url';
import {afterResponse} from '../after-response';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {getEntitlements} from '../entitlements';
import {dbLimited, lockNamed} from '../soft-limit';
import {idOf, invalid, objectOf, textField, type FieldError} from '../validation';
import {notFound, requireWorkspaceRole} from '../workspaces';
import {newShareToken} from './board-share';
import {armDrain, LOG_SIZE, MAX_ENDPOINTS, newEventId, webhooksAllowed} from '../webhooks/deliver';
import {isEventType, maskOf, TEST_EVENT, typesOf, WEBHOOK_EVENT_TYPES, type WebhookEvent, type WebhookEventType} from '../webhooks/events';
import {endpointSecret} from '../webhooks/signing';

/**
 * Outgoing webhooks (roadmap item 12, docs/product/features/webhooks.md): a workspace's owners and admins manage them
 * in Settings › Webhooks. Pro and Team plans (ROADMAP D6). Everyone else: 403 (a member below admin) or 404 (not a
 * member, another workspace), as the workspace's other admin screens. Mounted at `/` in `app.ts`.
 *
 *   GET    /workspaces/:id/webhooks                                   {available, endpoints, boards, eventTypes, max}
 *   POST   /workspaces/:id/webhooks                    {url, description?, events, boardId?, enabled?}  201 {endpoint, secret}
 *   PATCH  /workspaces/:id/webhooks/:hookId            any of those fields                             {endpoint}
 *   DELETE /workspaces/:id/webhooks/:hookId                                                             {ok}
 *   POST   /workspaces/:id/webhooks/:hookId/rotate     a new signing secret, shown ONCE                {secret}
 *   POST   /workspaces/:id/webhooks/:hookId/test       sends a `webhook.test` event                    202
 *   GET    /workspaces/:id/webhooks/:hookId/deliveries the newest LOG_SIZE deliveries (no bodies)      {items}
 *   POST   /workspaces/:id/webhooks/:hookId/deliveries/:deliveryId/redeliver                            202
 *
 * Every write refuses the store preview's read-only demo admin (D11). Create, rotate, test, redeliver and a change of address share a limit
 * of WRITES_PER_HOUR per workspace, counted in the database (`dbLimited`). Create, update, delete and rotate are
 * audited (no address in the audit: a receiver's address may carry its own secret). Every query has the workspace in
 * its `where`. The signing secret is derived, never stored (webhooks/signing.ts): it is in the answer of create and
 * rotate only.
 */

export const WRITES_PER_HOUR = 30;
const DESCRIPTION_MAX = 200;

const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

type EndpointBody = {url?: string; description?: string; events?: WebhookEventType[]; boardId?: number | null; enabled?: boolean};

/** Field by field; `partial` for PATCH (at least one field). The address rules are the shared ones (lib/webhook-url.ts). */
const endpointBody = (partial: boolean) =>
  validator('json', (value, c) => {
    const v = objectOf(value);
    if (!v) return invalid(c, {});
    const errors: Record<string, FieldError> = {};
    const out: EndpointBody = {};
    if (v.url !== undefined || !partial) {
      const url = checkWebhookUrl(v.url, hostOf(config.siteUrl));
      if (url.ok) out.url = url.url;
      else errors.url = {code: `webhook_url_${url.code}`, message: url.message};
    }
    if (v.description !== undefined) {
      const d = textField(v.description, 0, DESCRIPTION_MAX);
      if (d.ok) out.description = d.value;
      else errors.description = d.error;
    }
    if (v.events !== undefined || !partial) {
      const list = Array.isArray(v.events) ? v.events : null;
      if (!list || list.length === 0 || list.length > WEBHOOK_EVENT_TYPES.length || !list.every(isEventType)) {
        errors.events = {code: 'webhook_events', message: 'Choose at least one event.'};
      } else out.events = [...new Set(list)];
    }
    if (v.boardId !== undefined) {
      if (v.boardId === null) out.boardId = null;
      else {
        const id = typeof v.boardId === 'number' && Number.isSafeInteger(v.boardId) ? idOf(String(v.boardId)) : undefined;
        if (id) out.boardId = id;
        else errors.boardId = {code: 'invalid', message: 'Choose a board of this workspace, or all boards.'};
      }
    }
    if (v.enabled !== undefined) {
      if (typeof v.enabled === 'boolean') out.enabled = v.enabled;
      else errors.enabled = {code: 'invalid', message: 'Use true or false.'};
    }
    if (Object.keys(errors).length) return invalid(c, errors);
    if (partial && Object.keys(out).length === 0) return invalid(c, {input: {code: 'required', message: 'Choose something to change.'}});
    return out;
  });

const ENDPOINT_SELECT = {
  id: true,
  url: true,
  description: true,
  events: true,
  boardId: true,
  enabled: true,
  disabledReason: true,
  failureCount: true,
  createdAt: true,
  board: {select: {name: true}},
} as const;

type EndpointRow = {
  id: number;
  url: string;
  description: string;
  events: number;
  boardId: number | null;
  enabled: boolean;
  disabledReason: string | null;
  failureCount: number;
  createdAt: Date;
  board: {name: string} | null;
};

const endpointShape = (row: EndpointRow) => ({
  id: row.id,
  url: row.url,
  description: row.description,
  events: typesOf(row.events),
  boardId: row.boardId,
  boardName: row.board?.name ?? null,
  enabled: row.enabled,
  disabledReason: row.disabledReason,
  failureCount: row.failureCount,
  createdAt: row.createdAt.toISOString(),
});

type Gate = {status: 403 | 404 | 409 | 429; body: unknown; retryAfter?: number} | null;

/** The checks every write but delete shares, in order: demo admin, plan, read-only, then (when `limited`) the limit. */
async function writeGate(
  c: Parameters<typeof isDemoViewer>[0],
  db: Parameters<typeof getEntitlements>[0],
  workspaceId: number,
  limited: boolean,
): Promise<Gate> {
  if (await isDemoViewer(c)) return {status: 403, body: problem('forbidden', 'You do not have access to this.')};
  const ent = await getEntitlements(db, workspaceId);
  if (!ent) return {status: 404, body: problem('not_found', 'No such workspace.')};
  if (!webhooksAllowed(ent)) return {status: 403, body: problem('plan_feature', 'Webhooks are part of the Pro and Team plans. Upgrade the plan to use them.')};
  if (ent.readOnly) return {status: 409, body: problem('workspace_read_only', 'This workspace is read-only until its plan limits are fixed.')};
  if (limited && (await dbLimited(db, workspaceId, 'hooks-ws', WRITES_PER_HOUR, 3600))) {
    return {status: 429, body: problem('rate_limited', 'Too many webhook changes in this workspace. Try again in an hour.'), retryAfter: 3600};
  }
  return null;
}

const answer = (c: {json: (b: unknown, s: 403 | 404 | 409 | 429) => Response; header: (k: string, v: string) => void}, gate: NonNullable<Gate>) => {
  if (gate.retryAfter) c.header('Retry-After', String(gate.retryAfter));
  return c.json(gate.body, gate.status);
};

/** The board must be a live, shared board of THIS workspace (not a personal Inbox). */
const boardOfWorkspace = (db: Parameters<typeof getEntitlements>[0], workspaceId: number, boardId: number) =>
  db.board.findFirst({where: {id: boardId, workspaceId, inboxOf: null, archivedAt: null}, select: {id: true}});

const hookIdOf = (c: {req: {param: (n: string) => string}}) => idOf(c.req.param('hookId'));

export const webhookRoutes = new Hono()
  .use('/workspaces/:id/webhooks', noStore)
  .use('/workspaces/:id/webhooks/*', noStore)

  .get('/workspaces/:id/webhooks', withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId} = c.var;
    // Three bounded reads side by side: the plan, the endpoints (index (workspace_id, id); at most MAX_ENDPOINTS),
    // and the boards an endpoint may be limited to (index (workspace_id, archived_at, id)).
    const [ent, rows, boards] = await Promise.all([
      getEntitlements(db, workspaceId),
      db.webhookEndpoint.findMany({where: {workspaceId}, orderBy: {id: 'asc'}, take: MAX_ENDPOINTS * 2, select: ENDPOINT_SELECT}),
      db.board.findMany({where: {workspaceId, inboxOf: null, archivedAt: null}, orderBy: [{name: 'asc'}, {id: 'asc'}], take: 200, select: {id: true, name: true}}),
    ]);
    if (!ent) return notFound(c);
    return c.json({
      available: webhooksAllowed(ent),
      max: MAX_ENDPOINTS,
      eventTypes: WEBHOOK_EVENT_TYPES,
      endpoints: rows.map(endpointShape),
      boards,
    });
  })

  .post('/workspaces/:id/webhooks', endpointBody(false), withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId, viewer} = c.var;
    const input = c.req.valid('json');
    const gate = await writeGate(c, db, workspaceId, true);
    if (gate) return answer(c, gate);
    if (input.boardId && !(await boardOfWorkspace(db, workspaceId, input.boardId))) return notFound(c, 'board');
    const salt = newShareToken();
    // The cap holds under a parallel burst: a lock per workspace, then the bounded count, then the insert (soft-limit.ts).
    const row = await db.$transaction(async tx => {
      await lockNamed(tx, [`webhooks|${workspaceId}`]);
      const existing = await tx.webhookEndpoint.findMany({where: {workspaceId}, select: {id: true}, take: MAX_ENDPOINTS});
      if (existing.length >= MAX_ENDPOINTS) return null;
      return tx.webhookEndpoint.create({
        data: {
          workspaceId,
          url: input.url!,
          description: input.description ?? '',
          events: maskOf(input.events!),
          boardId: input.boardId ?? null,
          enabled: input.enabled ?? true,
          secretSalt: salt,
          createdBy: viewer.id!,
        },
        select: ENDPOINT_SELECT,
      });
    });
    if (!row) return c.json(problem('webhook_limit', `A workspace can have up to ${MAX_ENDPOINTS} webhooks. Delete one to add another.`), 409);
    const secret = await endpointSecret(config.jwtSecret, row.id, salt);
    await audit(db, {actorUserId: viewer.id, action: 'webhook.created', target: ['workspace', workspaceId], meta: {webhookId: row.id}});
    return c.json({endpoint: endpointShape(row), secret}, 201);
  })

  .patch('/workspaces/:id/webhooks/:hookId', endpointBody(true), withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId, viewer} = c.var;
    const hookId = hookIdOf(c);
    if (!hookId) return notFound(c, 'webhook');
    const input = c.req.valid('json');
    // A NEW address counts toward the hourly limit like a create (pointing a webhook somewhere else is the costly part).
    let newUrl = false;
    if (input.url !== undefined) {
      const current = await db.webhookEndpoint.findFirst({where: {id: hookId, workspaceId}, select: {url: true}});
      if (!current) return notFound(c, 'webhook');
      newUrl = current.url !== input.url;
    }
    const gate = await writeGate(c, db, workspaceId, newUrl);
    if (gate) return answer(c, gate);
    if (input.boardId && !(await boardOfWorkspace(db, workspaceId, input.boardId))) return notFound(c, 'board');
    const data: Record<string, unknown> = {};
    if (input.url !== undefined) data.url = input.url;
    if (input.description !== undefined) data.description = input.description;
    if (input.events !== undefined) data.events = maskOf(input.events);
    if (input.boardId !== undefined) data.boardId = input.boardId;
    if (input.enabled !== undefined) {
      data.enabled = input.enabled;
      // On again (by a person): its failures start over. Off by a person: not "failing".
      data.disabledReason = null;
      if (input.enabled) data.failureCount = 0;
    }
    const {count} = await db.webhookEndpoint.updateMany({where: {id: hookId, workspaceId}, data});
    if (count === 0) return notFound(c, 'webhook');
    const row = await db.webhookEndpoint.findFirst({where: {id: hookId, workspaceId}, select: ENDPOINT_SELECT});
    if (!row) return notFound(c, 'webhook');
    await audit(db, {actorUserId: viewer.id, action: 'webhook.updated', target: ['workspace', workspaceId], meta: {webhookId: hookId}});
    return c.json({endpoint: endpointShape(row)});
  })

  // Delete works on any plan and in a read-only workspace: taking a webhook away only stops data going out.
  .delete('/workspaces/:id/webhooks/:hookId', withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId, viewer} = c.var;
    const hookId = hookIdOf(c);
    if (!hookId) return notFound(c, 'webhook');
    if (await isDemoViewer(c)) return refuseDemo(c);
    const {count} = await db.webhookEndpoint.deleteMany({where: {id: hookId, workspaceId}});
    if (count === 0) return notFound(c, 'webhook');
    await audit(db, {actorUserId: viewer.id, action: 'webhook.deleted', target: ['workspace', workspaceId], meta: {webhookId: hookId}});
    return c.json({ok: true});
  })

  .post('/workspaces/:id/webhooks/:hookId/rotate', withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId, viewer} = c.var;
    const hookId = hookIdOf(c);
    if (!hookId) return notFound(c, 'webhook');
    const gate = await writeGate(c, db, workspaceId, true);
    if (gate) return answer(c, gate);
    const salt = newShareToken();
    const {count} = await db.webhookEndpoint.updateMany({where: {id: hookId, workspaceId}, data: {secretSalt: salt}});
    if (count === 0) return notFound(c, 'webhook');
    const secret = await endpointSecret(config.jwtSecret, hookId, salt);
    await audit(db, {actorUserId: viewer.id, action: 'webhook.secret_rotated', target: ['workspace', workspaceId], meta: {webhookId: hookId}});
    return c.json({secret});
  })

  .post('/workspaces/:id/webhooks/:hookId/test', withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId, viewer} = c.var;
    const hookId = hookIdOf(c);
    if (!hookId) return notFound(c, 'webhook');
    const endpoint = await db.webhookEndpoint.findFirst({where: {id: hookId, workspaceId}, select: {id: true, enabled: true}});
    if (!endpoint) return notFound(c, 'webhook');
    const gate = await writeGate(c, db, workspaceId, true);
    if (gate) return answer(c, gate);
    if (!endpoint.enabled) return c.json(problem('webhook_disabled', 'Turn the webhook on first.'), 409);
    const event: WebhookEvent = {
      id: newEventId(),
      type: TEST_EVENT,
      occurredAt: new Date().toISOString(),
      workspaceId,
      boardId: 0,
      cardId: 0,
      actorId: viewer.id!,
    };
    await db.webhookDelivery.create({
      data: {endpointId: hookId, workspaceId, eventId: event.id, eventType: TEST_EVENT, event, nextAttemptAt: new Date()},
      select: {id: true},
    });
    const url = c.req.url;
    // The job is armed after the answer; the request itself never calls the receiver.
    await afterResponse(c, 'webhook test', () => armDrain(db, url));
    return c.json({queued: true, eventId: event.id}, 202);
  })

  .get('/workspaces/:id/webhooks/:hookId/deliveries', withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId} = c.var;
    const hookId = hookIdOf(c);
    if (!hookId) return notFound(c, 'webhook');
    // Index (endpoint_id, id DESC); the workspace is in both wheres. Never a body: there is none to read.
    const [endpoint, rows] = await Promise.all([
      db.webhookEndpoint.findFirst({where: {id: hookId, workspaceId}, select: {id: true}}),
      db.webhookDelivery.findMany({
        where: {endpointId: hookId, workspaceId},
        orderBy: {id: 'desc'},
        take: LOG_SIZE,
        select: {id: true, eventId: true, eventType: true, status: true, attempts: true, statusCode: true, error: true, durationMs: true, attemptedAt: true, nextAttemptAt: true, createdAt: true},
      }),
    ]);
    if (!endpoint) return notFound(c, 'webhook');
    return c.json({
      items: rows.map(r => ({
        id: String(r.id),
        eventId: r.eventId,
        eventType: r.eventType,
        status: r.status,
        attempts: r.attempts,
        statusCode: r.statusCode,
        error: r.error,
        durationMs: r.durationMs,
        attemptedAt: r.attemptedAt?.toISOString() ?? null,
        nextAttemptAt: r.status === 'retrying' ? (r.nextAttemptAt?.toISOString() ?? null) : null,
        createdAt: r.createdAt.toISOString(),
      })),
    });
  })

  .post('/workspaces/:id/webhooks/:hookId/deliveries/:deliveryId/redeliver', withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId} = c.var;
    const hookId = hookIdOf(c);
    const rawDelivery = c.req.param('deliveryId');
    if (!hookId || !/^[1-9]\d{0,17}$/.test(rawDelivery)) return notFound(c, 'delivery');
    const deliveryId = BigInt(rawDelivery);
    const endpoint = await db.webhookEndpoint.findFirst({where: {id: hookId, workspaceId}, select: {id: true, enabled: true}});
    if (!endpoint) return notFound(c, 'webhook');
    const gate = await writeGate(c, db, workspaceId, true);
    if (gate) return answer(c, gate);
    if (!endpoint.enabled) return c.json(problem('webhook_disabled', 'Turn the webhook on first.'), 409);
    // Only a FINISHED delivery of this endpoint and workspace (one still queued is already on its way): the same
    // event id goes again, built from the card as it is now.
    const {count} = await db.webhookDelivery.updateMany({
      where: {id: deliveryId, endpointId: hookId, workspaceId, nextAttemptAt: null},
      data: {status: 'pending', attempts: 0, statusCode: null, error: null, durationMs: null, nextAttemptAt: new Date()},
    });
    if (count === 0) {
      const exists = await db.webhookDelivery.findFirst({where: {id: deliveryId, endpointId: hookId, workspaceId}, select: {id: true}});
      return exists ? c.json(problem('webhook_queued', 'That delivery is already queued.'), 409) : notFound(c, 'delivery');
    }
    const url = c.req.url;
    await afterResponse(c, 'webhook redeliver', () => armDrain(db, url));
    return c.json({queued: true}, 202);
  });
