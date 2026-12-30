import {Hono, type Context} from 'hono';
import {validator} from 'hono/validator';

import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import {can, problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {IdempotencyConflict, IDEMPOTENCY_KEY, idempotent} from '../../platform/idempotency';
import {STARTERS, starterById} from '../../content/templates';
import {BOARD_TEMPLATE_LIMITS as L, buildBoardPayload, MAX_BOARD_TEMPLATES, parseBoardPayload, previewOf, starterPayload, TOO_BIG, type BoardPayload} from '../board-template';
import {createBoardFromPayload} from '../board-template-create';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {boardLimitMessage, boardLimitReached, getEntitlements} from '../entitlements';
import {FIELD_ORDER} from '../field-shapes';
import {PERMISSIONS} from '../permissions';
import {idOf, invalid, objectOf, textField, type FieldError} from '../validation';
import {boardAccess, membership, notFound, rankOf} from '../workspaces';
import {boardCapReached, noStore} from './boards';

/**
 * Board templates with content (docs/product/features/board-templates.md). Mounted ONCE at `/` in `app.ts`.
 *
 *   GET    /workspaces/:id/board-templates          any workspace member: the workspace's board templates (≤ 30, newest
 *                                                   first): name, description and counts read with jsonb functions,
 *                                                   never the whole payload
 *   GET    /board-templates/:id                     members of its workspace: the preview (lists with card counts)
 *   POST   /boards/:id/save-template                {name, description?, cards?, sharePrivate?}: board admin and workspace
 *                                                   member+; a private board needs sharePrivate (409 without)
 *   DELETE /board-templates/:id                     its author or a workspace admin
 *   POST   /workspaces/:id/boards/from-template     {name, key, templateId | builtin, listNames?, cards?, visibility?}:
 *                                                   member+; one transaction through idempotent() (the same key, the
 *                                                   same board); the hourly board cap and the plan's board limit
 *
 * The workspace is IN every `where` (membership first): another workspace's template or board answers 404. The stored
 * payload is parsed in full on every use: a row that no longer parses cannot be used (404). The list checks a row's version and
 * outer shape in SQL and leaves out one that fails. Every write
 * refuses the read-only demo admin (ROADMAP D11).
 */

/** The payload's own keys (board-template.ts `parseBoardPayload`): a row with any other shape is not listed. */
const V1_KEYS = ['kind', 'version', 'lanes'];
const V2_LISTS = ['lists', 'labels', 'fields', 'cards', 'flows'];
const V2_KEYS = ['kind', 'version', 'description', ...V2_LISTS];

const BUILTINS = STARTERS.map(s => s.id) as string[];

const readOnly = () => problem('workspace_read_only', 'This workspace is read-only until its plan limits are fixed.');
const forbidden = (c: Context) => c.json(problem('forbidden', 'You do not have access to this.'), 403);
const rateLimited = (c: Context) => {
  c.header('Retry-After', '600');
  return c.json(problem('board_rate_limited', 'You created many boards in the last hour. Try again later.'), 429);
};

const saveBody = validator('json', (value, c) => {
  const v = objectOf(value);
  if (!v) return invalid(c, {name: {code: 'required', message: 'Enter a name.'}});
  const errors: Record<string, FieldError> = {};
  const name = textField(v.name, 1, L.name);
  if (!name.ok) errors.name = name.error;
  const description = v.description === undefined ? {ok: true as const, value: ''} : textField(v.description, 0, L.description);
  if (!description.ok) errors.description = description.error;
  if (v.cards !== undefined && typeof v.cards !== 'boolean') errors.cards = {code: 'invalid', message: 'Use true or false.'};
  if (!name.ok || !description.ok || Object.keys(errors).length) return invalid(c, errors);
  return {name: name.value, description: description.value, cards: v.cards !== false, sharePrivate: v.sharePrivate === true};
});

type FromBody = {name: string; key: string; templateId: number | null; builtin: string | null; listNames: string[] | null; cards: boolean; visibility: 'workspace' | 'private'};

const fromBody = validator('json', (value, c) => {
  const v = objectOf(value);
  if (!v) return invalid(c, {name: {code: 'required', message: 'Enter a name.'}});
  const errors: Record<string, FieldError> = {};
  const name = textField(v.name, 1, 80);
  if (!name.ok) errors.name = name.error;
  const key = typeof v.key === 'string' && IDEMPOTENCY_KEY.test(v.key) ? v.key : '';
  if (!key) errors.key = {code: 'required', message: 'Send a key of 16 to 64 letters, digits, - or _.'};
  const rawId = v.templateId;
  const templateId = rawId === undefined || rawId === null ? null : typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0 && rawId <= 2_147_483_647 ? rawId : 0;
  const builtin = typeof v.builtin === 'string' && BUILTINS.includes(v.builtin) ? v.builtin : v.builtin === undefined || v.builtin === null ? null : '';
  if (templateId === 0 || builtin === '' || (templateId === null) === (builtin === null)) errors.template = {code: 'required', message: 'Pick a template.'};
  let listNames: string[] | null = null;
  if (v.listNames !== undefined && v.listNames !== null) {
    const expected = builtin ? (starterById(builtin)?.lists.length ?? -1) : -1;
    if (!Array.isArray(v.listNames) || v.listNames.length !== expected) errors.listNames = {code: 'invalid', message: 'Send one name per list of the starter.'};
    else {
      listNames = [];
      for (const raw of v.listNames) {
        const n = textField(raw, 1, L.listName);
        if (n.ok) listNames.push(n.value);
        else errors.listNames = n.error;
      }
    }
  }
  if (v.cards !== undefined && typeof v.cards !== 'boolean') errors.cards = {code: 'invalid', message: 'Use true or false.'};
  const visibility = v.visibility ?? 'workspace';
  if (visibility !== 'workspace' && visibility !== 'private') errors.visibility = {code: 'invalid', message: 'Choose private or workspace.'};
  if (Object.keys(errors).length || !name.ok) return invalid(c, errors);
  return {name: name.value, key, templateId, builtin, listNames, cards: v.cards !== false, visibility} as FromBody;
});

type ListRow = {id: number; name: string; created_by: number | null; created_at: Date; description: string | null; lists: number; cards: number};
const itemOf = (r: ListRow, me: number) => ({
  id: r.id,
  name: r.name,
  description: (r.description ?? '').slice(0, L.description),
  lists: Math.min(Number(r.lists), L.lists),
  cards: Math.min(Number(r.cards), L.cards),
  mine: r.created_by === me,
  createdAt: r.created_at.toISOString(),
});

/** One stored template of a workspace the viewer is in (membership IN the query), parsed; null when it doesn't parse. */
async function loadTemplate(db: PrismaClient, id: number, userId: number) {
  const row = await db.cardTemplate.findFirst({
    where: {id, kind: 'board', workspace: {archivedAt: null, members: {some: {userId}}}},
    select: {id: true, name: true, workspaceId: true, createdBy: true, payload: true},
  });
  if (!row) return null;
  const parsed = parseBoardPayload(row.payload);
  return parsed.ok ? {...row, payload: parsed.value} : null;
}

/** Thrown inside the transaction so it rolls back and the key is freed (a later retry may then succeed). */
class Refusal extends Error {
  constructor(readonly reason: 'limit' | 'rate') {
    super(reason);
  }
}

export const boardTemplateRoutes = new Hono()
  .get('/workspaces/:id/board-templates', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const workspaceId = idOf(c.req.param('id'));
    const member = workspaceId ? await membership(db, workspaceId, userId) : null;
    if (!workspaceId || !member) return notFound(c);
    // Counts and the description straight from the jsonb: a list never loads 30 whole payloads (up to 512 KB each).
    const rows = await db.$queryRaw<ListRow[]>`
      SELECT id, name, created_by, created_at,
        CASE WHEN jsonb_typeof(payload->'description') = 'string' THEN left(payload->>'description', ${L.description}) END AS description,
        CASE WHEN jsonb_typeof(payload->'lists') = 'array' THEN jsonb_array_length(payload->'lists')
             WHEN jsonb_typeof(payload->'lanes') = 'array' THEN jsonb_array_length(payload->'lanes') ELSE 0 END AS lists,
        CASE WHEN jsonb_typeof(payload->'cards') = 'array' THEN jsonb_array_length(payload->'cards') ELSE 0 END AS cards
      FROM card_templates
      WHERE workspace_id = ${workspaceId} AND kind = 'board' AND CASE
        WHEN jsonb_typeof(payload) <> 'object' THEN false
        WHEN payload->'version' = '2'::jsonb THEN
          payload->>'kind' = 'board' AND payload - ${V2_KEYS}::text[] = '{}'::jsonb
          AND NOT EXISTS (SELECT 1 FROM unnest(${V2_LISTS}::text[]) k WHERE payload ? k AND jsonb_typeof(payload->k) <> 'array')
          AND NOT (jsonb_array_length(CASE WHEN jsonb_typeof(payload->'cards') = 'array' THEN payload->'cards' ELSE '[]' END) > 0
                   AND jsonb_array_length(CASE WHEN jsonb_typeof(payload->'lists') = 'array' THEN payload->'lists' ELSE '[]' END) = 0)
        WHEN NOT (payload ? 'version') OR payload->'version' = '1'::jsonb THEN
          payload - ${V1_KEYS}::text[] = '{}'::jsonb AND COALESCE(payload->>'kind', 'board') = 'board'
          AND (NOT (payload ? 'lanes') OR jsonb_typeof(payload->'lanes') = 'array')
        ELSE false END
      ORDER BY id DESC
      LIMIT ${MAX_BOARD_TEMPLATES}`;
    return c.json({items: rows.map(r => itemOf(r, userId)), max: MAX_BOARD_TEMPLATES, canCreate: member.rank >= rankOf('member'), canManage: member.rank >= rankOf('admin')});
  })

  .get('/board-templates/:id', withViewer, requireAuth, withDb, noStore, async c => {
    const id = idOf(c.req.param('id'));
    const t = id ? await loadTemplate(c.var.db, id, c.var.viewer.id!) : null;
    if (!t) return notFound(c, 'template');
    return c.json({id: t.id, name: t.name, preview: previewOf(t.payload)});
  })

  .post('/boards/:id/save-template', saveBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const boardId = idOf(c.req.param('id'));
    const access = boardId ? await boardAccess(db, boardId, userId) : null;
    if (!boardId || !access || access.inbox) return notFound(c, 'board');
    const {workspaceId} = access;
    if (!access.canAdmin || access.guest || rankOf(access.workspaceRole) < rankOf('member')) return forbidden(c);
    const body = c.req.valid('json');
    // The demo check, the plan state and the bounded item count are independent: one round trip.
    const [demo, ent, items] = await Promise.all([
      isDemoViewer(c),
      getEntitlements(db, workspaceId),
      body.cards
        ? // Counted BEFORE anything is loaded, and bounded: it stops at totalItems + 1 rows.
          db.$queryRaw<{n: number}[]>`
            SELECT count(*)::int AS n FROM (
              SELECT 1 FROM cards k
              JOIN lanes l ON l.id = k.lane_id AND l.archived_at IS NULL
              JOIN checklists ch ON ch.workspace_id = ${workspaceId} AND ch.card_id = k.id
              JOIN checklist_items i ON i.workspace_id = ${workspaceId} AND i.checklist_id = ch.id
              WHERE k.board_id = ${boardId} AND k.workspace_id = ${workspaceId} AND k.archived_at IS NULL
              LIMIT ${L.totalItems + 1}
            ) x`.then(r => r[0]?.n ?? 0)
        : Promise.resolve(0),
    ]);
    if (demo) return refuseDemo(c);
    // Every member of the workspace sees its templates: a private board's content needs an explicit confirmation.
    if (access.visibility === 'private' && !body.sharePrivate) {
      return c.json(problem('template_private_board', 'This board is private. Everyone in the workspace will see the template: confirm to save it.'), 409);
    }
    if (ent?.readOnly) return c.json(readOnly(), 409);
    const tooBig = (message: string) => c.json(problem('template_too_big', message), 409);
    if (items > L.totalItems) return tooBig(`A board with more than ${L.totalItems} checklist items cannot be saved with its cards. Save it without cards.`);
    const [source, cards] = await Promise.all([
      db.board.findFirst({
        where: {id: boardId, workspaceId, inboxOf: null},
        select: {
          lanes: {where: {archivedAt: null}, orderBy: [{position: 'asc'}, {id: 'asc'}], take: L.lists + 1, select: {id: true, name: true, colorHex: true, wipLimit: true}},
          labels: {orderBy: {id: 'asc'}, take: L.labels + 1, select: {id: true, name: true, colorHex: true}},
          customFields: {orderBy: [...FIELD_ORDER], take: L.fields, select: {id: true, name: true, type: true, options: {orderBy: {id: 'asc'}, take: L.options, select: {id: true, name: true, colorHex: true}}}},
          flows: {orderBy: {id: 'asc'}, take: L.flows, select: {name: true, enabled: true, config: true}},
        },
      }),
      body.cards
        ? db.card.findMany({
            where: {boardId, workspaceId, archivedAt: null, lane: {archivedAt: null}},
            orderBy: {id: 'asc'},
            take: L.cards + 1,
            // Only what a template may hold: no assignee, watcher, comment, file, vote, person value or mirror is read.
            select: {
              id: true,
              laneId: true,
              position: true,
              title: true,
              descriptionMd: true,
              priority: true,
              completedAt: true,
              coverColor: true,
              parentCardId: true,
              dueDate: true,
              startDate: true,
              labels: {take: L.labels, select: {labelId: true}},
              checklists: {orderBy: [{position: 'asc'}, {id: 'asc'}], take: L.checklists, select: {title: true, items: {orderBy: [{position: 'asc'}, {id: 'asc'}], take: L.items, select: {text: true, doneAt: true}}}},
              fieldValues: {take: L.fields, select: {fieldId: true, textValue: true, numberValue: true, dateValue: true, boolValue: true, optionId: true, urlValue: true}},
              fieldOptions: {take: L.fields * L.picks, select: {fieldId: true, optionId: true}},
            },
          })
        : Promise.resolve([]),
    ]);
    if (!source) return notFound(c, 'board');
    if (source.lanes.length > L.lists) return tooBig(`A template holds up to ${L.lists} lists. Archive some lists first.`);
    if (source.labels.length > L.labels) return tooBig(`A template holds up to ${L.labels} labels.`);
    if (cards.length > L.cards) return tooBig(`A board with more than ${L.cards} open cards cannot be saved with its cards. Save it without cards.`);
    const built = buildBoardPayload({lanes: source.lanes, labels: source.labels, fields: source.customFields, cards, flows: source.flows}, {description: body.description, cards: body.cards, today: new Date()});
    const parsed = parseBoardPayload(built.payload);
    if (!parsed.ok) return parsed.error.code === TOO_BIG ? tooBig(parsed.error.message) : invalid(c, {payload: parsed.error});
    const created = await db.$transaction(async tx => {
      // Saves in one workspace take turns, so the cap holds under double clicks.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${workspaceId}::int, 7103)`;
      if ((await tx.cardTemplate.count({where: {workspaceId, kind: 'board'}})) >= MAX_BOARD_TEMPLATES) return null;
      return tx.cardTemplate.create({
        data: {workspaceId, kind: 'board', name: body.name, payload: parsed.value as unknown as Prisma.InputJsonValue, createdBy: userId},
        select: {id: true, name: true, createdBy: true, createdAt: true},
      });
    });
    if (!created) return c.json(problem('limit_reached', `A workspace keeps up to ${MAX_BOARD_TEMPLATES} board templates.`), 409);
    const p = parsed.value;
    await audit(db, {actorUserId: userId, action: 'board_template.created', target: ['board_template', created.id], meta: {workspaceId, boardId, cards: p.cards.length, private: access.visibility === 'private'}});
    return c.json(
      {
        item: itemOf({id: created.id, name: created.name, created_by: created.createdBy, created_at: created.createdAt, description: p.description, lists: p.lists.length, cards: p.cards.length}, userId),
        dropped: built.dropped,
      },
      201
    );
  })

  .delete('/board-templates/:id', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const id = idOf(c.req.param('id'));
    const row = id ? await db.cardTemplate.findFirst({where: {id, kind: 'board', workspace: {archivedAt: null, members: {some: {userId}}}}, select: {workspaceId: true, createdBy: true}}) : null;
    if (!id || !row) return notFound(c, 'template');
    const [member, demo] = await Promise.all([membership(db, row.workspaceId, userId), isDemoViewer(c)]);
    if (!member) return notFound(c, 'template');
    if (row.createdBy !== userId && member.rank < rankOf('admin')) return forbidden(c);
    if (demo) return refuseDemo(c);
    // Deleting frees room, so it is allowed in a read-only workspace.
    const {count} = await db.cardTemplate.deleteMany({where: {id, workspaceId: row.workspaceId, kind: 'board'}});
    if (!count) return notFound(c, 'template');
    await audit(db, {actorUserId: userId, action: 'board_template.deleted', target: ['board_template', id], meta: {workspaceId: row.workspaceId, own: row.createdBy === userId}});
    return c.json({ok: true});
  })

  .post('/workspaces/:id/boards/from-template', fromBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const workspaceId = idOf(c.req.param('id'));
    const member = workspaceId ? await membership(db, workspaceId, userId) : null;
    if (!workspaceId || !member) return notFound(c);
    if (member.rank < rankOf('member')) return forbidden(c);
    const body = c.req.valid('json') as FromBody;
    // Independent reads in one round trip: the demo check, the template (workspace scope IN the query), the plan state
    // and board:flows. The hourly cap is decided inside the transaction (under the per-user lock), AFTER the key: a retry
    // of a board already made answers that board, never 429.
    const [demo, row, ent, mayFlow] = await Promise.all([
      isDemoViewer(c),
      body.templateId !== null ? db.cardTemplate.findFirst({where: {id: body.templateId, workspaceId, kind: 'board'}, select: {name: true, payload: true}}) : Promise.resolve(null),
      getEntitlements(db, workspaceId),
      can(c as unknown as Parameters<typeof can>[0], PERMISSIONS.BOARD_FLOWS),
    ]);
    if (demo) return refuseDemo(c);

    let payload: BoardPayload | null;
    let templateName: string;
    if (body.templateId !== null) {
      // A template of another workspace (or one that no longer parses) is a 404.
      const parsed = row ? parseBoardPayload(row.payload) : null;
      if (!row || !parsed?.ok) return notFound(c, 'template');
      payload = parsed.value;
      templateName = row.name;
    } else {
      payload = starterPayload(body.builtin!, body.listNames ?? undefined);
      templateName = starterById(body.builtin!)?.name ?? 'Starter';
    }
    if (!payload) return notFound(c, 'template');
    if (ent?.readOnly) return c.json(readOnly(), 409);
    // Flows come along only where a flow could be made by hand: the plan has Flows and the person holds board:flows.
    const withFlows = payload.flows.length > 0 && !!ent?.features.flows && mayFlow;
    const request = {workspaceId, name: body.name, templateId: body.templateId, builtin: body.builtin, listNames: body.listNames, cards: body.cards, visibility: body.visibility};
    try {
      const {value} = await idempotent(db, {scope: `board-template:${userId}`, key: body.key, request}, async tx => {
        if (await boardCapReached(tx, workspaceId, userId)) throw new Refusal('rate');
        // The plan's open-board limit (Free: 10), decided under the workspace row lock, as for any new board.
        if (ent && (await boardLimitReached(tx, workspaceId, ent.limits.maxBoards))) throw new Refusal('limit');
        const board = await createBoardFromPayload(tx, {workspaceId, userId, name: body.name, visibility: body.visibility, payload: payload!, keepCards: body.cards, withFlows, templateName});
        return {board, skipped: {flows: withFlows ? 0 : payload!.flows.length}};
      });
      return c.json(value, 201);
    } catch (error) {
      if (error instanceof Refusal) {
        return error.reason === 'rate' ? rateLimited(c) : c.json(problem('board_limit_reached', boardLimitMessage(ent?.limits.maxBoards ?? 0)), 409);
      }
      if (error instanceof IdempotencyConflict) return c.json(problem(error.code, error.message), 409);
      throw error;
    }
  });
