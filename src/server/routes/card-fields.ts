import {Hono} from 'hono';
import {generateKeyBetween} from 'fractional-indexing';

import type {PrismaClient} from '../../generated/prisma/client';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {reserveCardNumbers} from '../card-number';
import {copyCardParts} from '../card-copy';
import {getEntitlements, MAX_CARDS_PER_LANE} from '../entitlements';
import {accessSelect, resolveAccess} from '../board-access-via';
import {FIELD_LIMITS, FIELD_ORDER, FIELD_TYPES, type FieldType, type FieldValue, fieldCols, fieldShape, multiCols, OPTION_TYPES, personIds, type PickGroup, valueCols, valueMap} from '../field-shapes';
import {boardPeople} from '../field-people';
import {FIELD_VALUE_LIMITS, multiIds, parseFieldUrl} from '../../lib/field-values';
import {boardAccess, notFound, boardReachable} from '../workspaces';
import {hasUnstorableChars, idOf, invalid, textField, UNSTORABLE_MESSAGE, type FieldError} from '../validation';
import {atomically, body, bumpRev, cardCtx, dateOnly, eligible, errAt, finish, Gone, hexOf, badHex, noStore, refused, send, type Parsed} from './card-detail';
import {Prisma} from '../../generated/prisma/client';
import {webhooksAfterResponse} from '../webhooks/deliver';

/**
 * Custom fields (Trello's "Custom Fields"): a board defines them, every card on it can hold a value.
 *
 *   POST   /boards/:id/fields          name, type (+ dropdown / multi options) PATCH|DELETE /fields/:id
 *   PUT    /boards/:id/fields/order    { ids } every field of the board, in its new order
 *   POST   /fields/:id/options         PATCH|DELETE /field-options/:id
 *   PUT    /cards/:id/fields/:fieldId  { value } for the field's type; null clears it
 *   POST   /cards/:id/copy             a copy of the card at the end of its lane (labels, people, fields, checklists)
 *   GET    /boards/:id/field-values    the board's fields and the values of its open cards (the Table view's columns)
 *
 * A card's fields and values are read with the card (`GET /cards/:id/detail`); the Table view reads them board-wide
 * (docs/product/features/table-view.md). Types: text, number, date, checkbox, dropdown, and multi (several options,
 * card_field_options), url (http/https only, never fetched) and person (someone who can see the board; a name only)
 * (docs/product/features/custom-field-types.md).
 *
 * Same rules as card-detail.ts: the visitor's workspace membership is IN the first query, every write carries
 * `workspace_id`, runs in ONE transaction that bumps `boards.rev` and writes an `activity` row.
 */

type Fail = {status: 403 | 404 | 409; body: ReturnType<typeof problem>};
const fail = (status: Fail['status'], error: string, message: string): Fail => ({status, body: problem(error, message)});

/** The board and the right to edit its fields (any member who can write; read-only workspaces and archived boards refuse). */
async function boardWrite(db: PrismaClient, userId: number, boardId: number | undefined) {
  const access = boardId ? await boardAccess(db, boardId, userId) : null;
  if (!boardId || !access) return fail(404, 'not_found', 'No such board.');
  if (!access.canWrite) return fail(403, 'forbidden', 'You do not have access to this.');
  if (access.archived) return fail(409, 'board_archived', 'This board is archived.');
  const ent = await getEntitlements(db, access.workspaceId);
  if (ent?.readOnly) return fail(409, 'workspace_read_only', 'This workspace is read-only until its plan limits are fixed.');
  return {boardId, workspaceId: access.workspaceId};
}
const failed = (r: object): r is Fail => 'status' in r;

const MEMBER_OF = (userId: number) => ({board: boardReachable(userId)});

const optionInput = (v: Record<string, unknown>): Parsed<{name: string; colorHex: string}> => {
  const name = textField(v.name, 1, 40);
  if (!name.ok) return errAt('name', name.error);
  const hex = hexOf(v.colorHex);
  return hex ? {ok: true, value: {name: name.value, colorHex: hex}} : errAt('colorHex', badHex);
};

const fieldBody = body(v => {
  const name = textField(v.name, 1, 40);
  if (!name.ok) return errAt('name', name.error);
  const type = v.type;
  if (typeof type !== 'string' || !(FIELD_TYPES as readonly string[]).includes(type)) return errAt('type', {code: 'invalid', message: 'Unknown field type.'});
  const options: {name: string; colorHex: string}[] = [];
  if (v.options !== undefined) {
    if (!Array.isArray(v.options) || v.options.length > FIELD_LIMITS.optionsPerField || (v.options.length > 0 && !OPTION_TYPES.includes(type))) {
      return errAt('options', {code: 'invalid', message: `Only dropdown and multi-select fields take options, up to ${FIELD_LIMITS.optionsPerField}.`});
    }
    for (const raw of v.options) {
      const o = optionInput(raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {});
      if (!o.ok) return {ok: false, errors: o.errors};
      options.push(o.value);
    }
  }
  return {ok: true, value: {name: name.value, type: type as FieldType, options}};
});
const renameBody = body(v => {
  const name = textField(v.name, 1, 40);
  return name.ok ? {ok: true, value: {name: name.value}} : errAt('name', name.error);
});
/** The board's whole field list in its new order: unique ids, at most a board's worth. */
const orderBody = body(v => {
  const ids = Array.isArray(v.ids) ? v.ids : null;
  if (!ids || ids.length < 1 || ids.length > FIELD_LIMITS.perBoard || !ids.every(id => Number.isSafeInteger(id) && (id as number) > 0) || new Set(ids).size !== ids.length) {
    return errAt('ids', {code: 'invalid', message: `Send the board's field ids (1 to ${FIELD_LIMITS.perBoard}), each once.`});
  }
  return {ok: true, value: {ids: ids as number[]}};
});
const optionBody = body(optionInput);
const optionPatchBody = body(v => {
  const out: {name?: string; colorHex?: string} = {};
  if (v.name !== undefined) {
    const name = textField(v.name, 1, 40);
    if (!name.ok) return errAt('name', name.error);
    out.name = name.value;
  }
  if (v.colorHex !== undefined) {
    const hex = hexOf(v.colorHex);
    if (!hex) return errAt('colorHex', badHex);
    out.colorHex = hex;
  }
  return Object.keys(out).length ? {ok: true, value: out} : errAt('name', {code: 'required', message: 'Nothing to change.'});
});
const valueBody = body(v => ('value' in v ? {ok: true, value: {value: v.value}} : errAt('value', {code: 'required', message: 'Send a value (or null to clear it).'})));

/** A field the visitor can edit, reached through its board. */
async function fieldFor(db: PrismaClient, userId: number, fieldId: number | undefined) {
  const field = fieldId ? await db.customField.findFirst({where: {id: fieldId, ...MEMBER_OF(userId)}, select: {id: true, boardId: true, workspaceId: true, name: true}}) : null;
  if (!field) return fail(404, 'not_found', 'No such field.');
  const ctx = await boardWrite(db, userId, field.boardId);
  if (failed(ctx)) return ctx;
  return {...ctx, field};
}

/** The Table view shows at most this many cards; the values read is bounded to as many cards' worth of values. */
export const TABLE_CARDS = 1000;

type ValueRow = Parameters<typeof valueMap>[0][number] & {cardId: number};
type PickRow = PickGroup & {cardId: number};
/** `{[cardId]: {[fieldId]: value}}`: a card without values has no key. */
function byCard(rows: ValueRow[], picks: PickRow[], fields: Parameters<typeof valueMap>[1], people: ReadonlyMap<number, string>) {
  const grouped = new Map<number, {rows: ValueRow[]; picks: PickRow[]}>();
  const of = (cardId: number) => {
    let g = grouped.get(cardId);
    if (!g) grouped.set(cardId, (g = {rows: [], picks: []}));
    return g;
  };
  for (const r of rows) of(r.cardId).rows.push(r);
  for (const p of picks) of(p.cardId).picks.push(p);
  const values: Record<string, Record<string, FieldValue>> = {};
  for (const [cardId, g] of grouped) {
    const map = valueMap(g.rows, fields, g.picks, people);
    if (Object.keys(map).length) values[String(cardId)] = map;
  }
  return values;
}

export const cardFieldRoutes = new Hono()
  /* ---- the board's fields and its open cards' values (the Table view's columns) ---- */
  // Read only. The board, boardAccess()'s columns and its fields in ONE query (the visitor's membership or seat is IN
  // its where: another workspace's board, a private board without a seat, someone else's inbox → 404); then ONE
  // bounded values query (TABLE_CARDS cards x the board's fields, index card_field_values(field_id, card_id)) and, beside
  // it, ONE bounded multi-select query: one row per (card, field) with its options as an array (array_agg), so at most
  // TABLE_CARDS x the multi fields small rows reach the Worker, never one object per option (index
  // card_field_options(field_id, card_id)); then, only when a person field is set, ONE query for those people's names and access (boardPeople).
  // `partial: true` when a bound was hit (the first possibly cut card and those after it are left out, so every card
  // comes whole).
  .get('/boards/:id/field-values', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const boardId = idOf(c.req.param('id'));
    if (!boardId) return notFound(c, 'board');
    const board = await db.board.findFirst({
      where: {id: boardId, ...boardReachable(userId)},
      select: {...accessSelect(userId), customFields: {orderBy: [...FIELD_ORDER], take: FIELD_LIMITS.perBoard, select: {...fieldCols, workspaceId: true}}},
    });
    const access = board ? resolveAccess(board, userId) : null;
    if (!board || !access) return notFound(c, 'board');
    const {workspaceId} = access;
    const rev = String(board.rev);
    const fields = board.customFields.filter(f => f.workspaceId === workspaceId);
    if (!fields.length) return c.json({fields: [], values: {}, partial: false, rev});
    const take = TABLE_CARDS * fields.length;
    const multi = fields.filter(f => f.type === 'multi').map(f => f.id);
    const takePicks = TABLE_CARDS * multi.length;
    const [rows, picks] = await Promise.all([
      db.cardFieldValue.findMany({
        where: {workspaceId, fieldId: {in: fields.map(f => f.id)}, card: {workspaceId, boardId, archivedAt: null}},
        orderBy: [{cardId: 'asc'}, {fieldId: 'asc'}],
        take: take + 1,
        select: {cardId: true, ...valueCols},
      }),
      multi.length
        ? db.$queryRaw<PickRow[]>`
            SELECT p.card_id AS "cardId", p.field_id AS "fieldId", array_agg(p.option_id ORDER BY p.option_id) AS "optionIds"
            FROM card_field_options p
            JOIN cards c ON c.id = p.card_id AND c.workspace_id = ${workspaceId}::int AND c.board_id = ${boardId}::int AND c.archived_at IS NULL
            WHERE p.workspace_id = ${workspaceId}::int AND p.field_id IN (${Prisma.join(multi)})
            GROUP BY p.card_id, p.field_id
            ORDER BY p.card_id, p.field_id
            LIMIT ${takePicks + 1}`
        : [],
    ]);
    // Both lists are in card order: the first card a bound may have cut, and every card after it, is left out of both.
    let cut = Infinity;
    if (rows.length > take) cut = rows[take]!.cardId;
    if (picks.length > takePicks) cut = Math.min(cut, picks[takePicks]!.cardId);
    const partial = cut !== Infinity;
    const keptRows = partial ? rows.filter(r => r.cardId < cut) : rows;
    const keptPicks = partial ? picks.filter(p => p.cardId < cut) : picks;
    const people = await boardPeople(db, {workspaceId, boardId, visibility: board.visibility, inboxOf: board.inboxOf}, personIds(keptRows));
    return c.json({fields: fields.map(fieldShape), values: byCard(keptRows, keptPicks, fields, people), partial, rev});
  })

  .post('/boards/:id/fields', fieldBody, withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await boardWrite(c.var.db, userId, idOf(c.req.param('id')));
    if (failed(ctx)) return c.json(ctx.body, ctx.status);
    const input = c.req.valid('json');
    const out = await atomically(c.var.db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      const {_count, _max} = await tx.customField.aggregate({where: {workspaceId: ctx.workspaceId, boardId: ctx.boardId}, _count: {_all: true}, _max: {position: true}});
      if (_count._all >= FIELD_LIMITS.perBoard) return 'limit' as const;
      const field = await tx.customField.create({
        data: {
          workspaceId: ctx.workspaceId,
          boardId: ctx.boardId,
          name: input.name,
          type: input.type,
          position: (_max.position ?? 0) + 1,
          options: {create: input.options.map(o => ({workspaceId: ctx.workspaceId, name: o.name, colorHex: o.colorHex}))},
        },
        select: fieldCols,
      });
      await tx.activity.create({data: {workspaceId: ctx.workspaceId, boardId: ctx.boardId, actorId: userId, kind: 'field.created', meta: {fieldId: field.id, name: field.name}}});
      return {field: fieldShape(field), rev: String(rev)};
    });
    if (out === 'limit') return c.json(problem('limit_reached', `A board holds up to ${FIELD_LIMITS.perBoard} custom fields.`), 409);
    return out ? c.json(out, 201) : notFound(c, 'board');
  })

  /* The whole list, so two people dragging at once can't interleave: a list that no longer matches the board is refused (409 stale). */
  .put('/boards/:id/fields/order', orderBody, withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await boardWrite(c.var.db, userId, idOf(c.req.param('id')));
    if (failed(ctx)) return c.json(ctx.body, ctx.status);
    const {ids} = c.req.valid('json');
    const out = await atomically(c.var.db, async tx => {
      const current = await tx.customField.findMany({where: {boardId: ctx.boardId, workspaceId: ctx.workspaceId}, take: FIELD_LIMITS.perBoard + 1, select: {id: true}});
      const known = new Set(current.map(f => f.id));
      if (current.length !== ids.length || !ids.every(id => known.has(id))) return 'stale' as const;
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      await tx.$executeRaw`
        UPDATE custom_fields f SET position = v.pos::int
        FROM unnest(${ids}::int[]) WITH ORDINALITY AS v(id, pos)
        WHERE f.id = v.id AND f.board_id = ${ctx.boardId} AND f.workspace_id = ${ctx.workspaceId}`;
      await tx.activity.create({data: {workspaceId: ctx.workspaceId, boardId: ctx.boardId, actorId: userId, kind: 'field.reordered', meta: {count: ids.length}}});
      return {ids, rev: String(rev)};
    });
    if (out === 'stale') return c.json(problem('stale', 'The fields changed meanwhile. Reload and try again.'), 409);
    return out ? c.json(out) : notFound(c, 'board');
  })

  .patch('/fields/:id', renameBody, withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await fieldFor(c.var.db, userId, idOf(c.req.param('id')));
    if (failed(ctx)) return c.json(ctx.body, ctx.status);
    const {name} = c.req.valid('json');
    const out = await atomically(c.var.db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      const {count} = await tx.customField.updateMany({where: {id: ctx.field.id, boardId: ctx.boardId, workspaceId: ctx.workspaceId}, data: {name}});
      if (!count) throw new Gone();
      await tx.activity.create({data: {workspaceId: ctx.workspaceId, boardId: ctx.boardId, actorId: userId, kind: 'field.renamed', meta: {fieldId: ctx.field.id, name}}});
      return {rev: String(rev)};
    });
    return out ? c.json({field: {id: ctx.field.id, name}, ...out}) : notFound(c, 'field');
  })

  .delete('/fields/:id', withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await fieldFor(c.var.db, userId, idOf(c.req.param('id')));
    if (failed(ctx)) return c.json(ctx.body, ctx.status);
    const out = await atomically(c.var.db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      await tx.customField.deleteMany({where: {id: ctx.field.id, boardId: ctx.boardId, workspaceId: ctx.workspaceId}});
      await tx.activity.create({data: {workspaceId: ctx.workspaceId, boardId: ctx.boardId, actorId: userId, kind: 'field.deleted', meta: {name: ctx.field.name}}});
      return {rev: String(rev)};
    });
    return out ? c.json(out) : notFound(c, 'field');
  })

  .post('/fields/:id/options', optionBody, withViewer, requireAuth, withDb, noStore, async c => {
    const userId = c.var.viewer.id!;
    const ctx = await fieldFor(c.var.db, userId, idOf(c.req.param('id')));
    if (failed(ctx)) return c.json(ctx.body, ctx.status);
    const input = c.req.valid('json');
    const out = await atomically(c.var.db, async tx => {
      const field = await tx.customField.findFirst({where: {id: ctx.field.id, boardId: ctx.boardId, workspaceId: ctx.workspaceId}, select: {type: true}});
      if (!field) return null;
      if (!OPTION_TYPES.includes(field.type)) return 'type' as const;
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      if ((await tx.customFieldOption.count({where: {fieldId: ctx.field.id, workspaceId: ctx.workspaceId}})) >= FIELD_LIMITS.optionsPerField) return 'limit' as const;
      const option = await tx.customFieldOption.create({data: {fieldId: ctx.field.id, workspaceId: ctx.workspaceId, ...input}, select: {id: true, name: true, colorHex: true}});
      return {option, rev: String(rev)};
    });
    if (out === 'limit') return c.json(problem('limit_reached', `A field holds up to ${FIELD_LIMITS.optionsPerField} options.`), 409);
    if (out === 'type') return invalid(c, {type: {code: 'invalid', message: 'Only dropdown and multi-select fields have options.'}});
    return out ? c.json(out, 201) : notFound(c, 'field');
  })

  .patch('/field-options/:id', optionPatchBody, withViewer, requireAuth, withDb, noStore, async c => optionWrite(c, {update: c.req.valid('json')}))
  .delete('/field-options/:id', withViewer, requireAuth, withDb, noStore, async c => optionWrite(c, 'delete'))

  /* ---- copy: the same card, last in its lane. Comments, attachments and the done mark stay behind. ---- */
  .post('/cards/:id/copy', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const ctx = await cardCtx(db, userId, idOf(c.req.param('id')), 'write');
    if (refused(ctx)) return send(c, ctx);
    const src = await db.card.findFirst({
      where: {id: ctx.cardId, boardId: ctx.boardId, workspaceId: ctx.workspaceId},
      select: {
        title: true, laneId: true, descriptionMd: true, priority: true, estimateMinutes: true, startDate: true, dueDate: true, coverColor: true, coverFull: true,
        labels: {select: {labelId: true}, take: 50},
        members: {select: {userId: true}, take: 50},
        fieldValues: {select: {fieldId: true, textValue: true, numberValue: true, dateValue: true, boolValue: true, optionId: true, urlValue: true, personId: true}, take: FIELD_LIMITS.perBoard},
        fieldOptions: {select: multiCols, take: FIELD_LIMITS.perBoard * FIELD_VALUE_LIMITS.multiPerCard},
        checklists: {orderBy: [{position: 'asc'}, {id: 'asc'}], take: 20, select: {title: true, position: true, items: {orderBy: [{position: 'asc'}, {id: 'asc'}], take: 100, select: {text: true, position: true}}}},
      },
    });
    if (!src) return notFound(c, 'card');
    // Only assignees who can still see this board come along (MAP-10): someone deactivated or without a seat any more
    // stays on the original card but is never put on a new one (the same rule as assigning, `eligible`). A person-field
    // value comes along only while that person is in the board's audience (`boardPeople`, the rule every read and the
    // recurring copy use, so a value is never copied that would read "Former member").
    const [keep, people] = await Promise.all([
      eligible(db, ctx, src.members.map(m => m.userId), src.members.length).then(ids => new Set(ids)),
      boardPeople(db, {workspaceId: ctx.workspaceId, boardId: ctx.boardId, visibility: ctx.access.visibility, inboxOf: ctx.inboxOf}, personIds(src.fieldValues)),
    ]);
    const parts = {
      ...src,
      members: src.members.filter(m => keep.has(m.userId)),
      fieldValues: src.fieldValues.filter(v => v.personId === null || people.has(v.personId)),
    };
    const out = await atomically(db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      const last = await tx.card.findFirst({where: {workspaceId: ctx.workspaceId, laneId: src.laneId, archivedAt: null}, orderBy: [{position: 'desc'}, {id: 'desc'}], select: {position: true}});
      const room = await tx.$queryRaw<{id: number}[]>`
        UPDATE lanes SET card_count = card_count + 1, updated_rev = ${rev}
        WHERE id = ${src.laneId} AND board_id = ${ctx.boardId} AND workspace_id = ${ctx.workspaceId} AND archived_at IS NULL
          AND card_count + 1 <= ${MAX_CARDS_PER_LANE}::int
        RETURNING id`;
      if (!room[0]) {
        // Refused: an archived lane (a copy never lands there) or a full one; the extra read runs only on refusal.
        const open = await tx.lane.findFirst({where: {id: src.laneId, workspaceId: ctx.workspaceId, archivedAt: null}, select: {id: true}});
        return open ? ('full' as const) : ('lane_gone' as const);
      }
      const items = src.checklists.reduce((n, l) => n + l.items.length, 0);
      const number = await reserveCardNumbers(tx, ctx.boardId, ctx.workspaceId, 1);
      const copy = await tx.card.create({
        data: {
          number,
          boardId: ctx.boardId, laneId: src.laneId, workspaceId: ctx.workspaceId,
          title: `${src.title} (copy)`.slice(0, 200),
          descriptionMd: src.descriptionMd, priority: src.priority, estimateMinutes: src.estimateMinutes, startDate: src.startDate, dueDate: src.dueDate,
          // A colour cover comes along (an image cover does not: the copy has no attachments).
          coverColor: src.coverColor, coverFull: src.coverFull,
          position: generateKeyBetween(last?.position ?? null, null),
          checklistTotal: items, checklistDone: 0, updatedRev: rev, createdBy: userId,
        },
        select: {id: true},
      });
      await copyCardParts(tx, ctx.workspaceId, copy.id, parts);
      await tx.activity.create({data: {workspaceId: ctx.workspaceId, boardId: ctx.boardId, cardId: copy.id, actorId: userId, kind: 'card.created', meta: {title: `${src.title} (copy)`, copiedFrom: ctx.cardId}}});
      return {cardId: copy.id, rev: String(rev)};
    });
    if (out === 'full') return c.json(problem('lane_card_limit', `A list holds up to ${MAX_CARDS_PER_LANE} cards.`), 409);
    if (out === 'lane_gone') return notFound(c, 'lane');
    if (!out) return notFound(c, 'card');
    // Roadmap item 12: the copy is a new card for the workspace's webhooks.
    await webhooksAfterResponse(c, db, [{type: 'card.created', workspaceId: ctx.workspaceId, boardId: ctx.boardId, cardId: out.cardId, actorId: userId}]);
    return c.json(out, 201);
  })

  /* ---- a card's value ---- */
  .put('/cards/:id/fields/:fieldId', valueBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const ctx = await cardCtx(db, userId, idOf(c.req.param('id')), 'write');
    if (refused(ctx)) return send(c, ctx);
    const fieldId = idOf(c.req.param('fieldId'));
    const field = fieldId ? await db.customField.findFirst({where: {id: fieldId, boardId: ctx.boardId, workspaceId: ctx.workspaceId}, select: {id: true, name: true, type: true}}) : null;
    if (!field) return notFound(c, 'field');
    const {value} = c.req.valid('json') as {value: unknown};
    const bad = (message: string) => invalid(c, {value: {code: 'invalid', message} as FieldError});
    // One typed column per kind; `null` (or an empty text) clears the value.
    const row: {textValue?: string; numberValue?: number; dateValue?: Date; boolValue?: boolean; optionId?: number; urlValue?: string; personId?: number} = {};
    // A multi-select's options (card_field_options rows, never a value row); empty clears it.
    let picks: number[] = [];
    if (value !== null) {
      if (field.type === 'text') {
        const text = typeof value === 'string' ? value.trim() : null;
        if (text === null || text.length > 200) return bad('Use at most 200 characters.');
        if (hasUnstorableChars(text)) return bad(UNSTORABLE_MESSAGE);
        if (text) row.textValue = text;
      } else if (field.type === 'number') {
        if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e12) return bad('Enter a number.');
        row.numberValue = value;
      } else if (field.type === 'date') {
        const d = dateOnly(value);
        if (!d.ok || !d.value) return bad('Use a date like 2026-12-31.');
        row.dateValue = d.value;
      } else if (field.type === 'checkbox') {
        if (typeof value !== 'boolean') return bad('Use true or false.');
        row.boolValue = value;
      } else if (field.type === 'url') {
        const text = typeof value === 'string' ? value.trim() : null;
        if (text !== '') {
          const url = parseFieldUrl(text);
          if (!url) return bad(`Enter a link starting with http:// or https:// (up to ${FIELD_VALUE_LIMITS.urlMax} characters).`);
          row.urlValue = url;
        }
      } else if (field.type === 'person') {
        // Someone who can see this board, by the same rule as assigning (`eligible`); never an email.
        const personId = idOf(typeof value === 'number' ? String(value) : value);
        const [ok] = personId ? await eligible(db, ctx, [personId], 1) : [];
        if (!ok) return bad('Pick someone who can see this board.');
        row.personId = ok;
      } else if (field.type === 'multi') {
        const ids = multiIds(value);
        if (!ids) return bad(`Pick up to ${FIELD_VALUE_LIMITS.multiPerCard} options.`);
        const found = ids.length ? await db.customFieldOption.findMany({where: {id: {in: ids}, fieldId: field.id, workspaceId: ctx.workspaceId}, select: {id: true}, take: ids.length}) : [];
        if (found.length !== ids.length) return bad('Pick from the field\'s options.');
        picks = ids;
      } else {
        const optionId = idOf(typeof value === 'number' ? String(value) : value);
        const ok = optionId ? await db.customFieldOption.findFirst({where: {id: optionId, fieldId: field.id, workspaceId: ctx.workspaceId}, select: {id: true}}) : null;
        if (!ok) return bad('Pick one of the options.');
        row.optionId = ok.id;
      }
    }
    const clears = field.type === 'multi' ? picks.length === 0 : Object.keys(row).length === 0;
    const out = await atomically(db, async tx => {
      const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
      const key = {cardId: ctx.cardId, fieldId: field.id};
      if (field.type === 'multi') {
        // The whole set is replaced. The insert takes only options still on this field (one deleted meanwhile is skipped).
        await tx.cardFieldOption.deleteMany({where: {...key, workspaceId: ctx.workspaceId}});
        if (picks.length) {
          await tx.$executeRaw`
            INSERT INTO card_field_options (card_id, field_id, option_id, workspace_id)
            SELECT ${ctx.cardId}::int, ${field.id}::int, o.id, ${ctx.workspaceId}::int
            FROM custom_field_options o
            WHERE o.id IN (${Prisma.join(picks)}) AND o.field_id = ${field.id}::int AND o.workspace_id = ${ctx.workspaceId}::int
            ON CONFLICT DO NOTHING`;
        }
      } else if (clears) await tx.cardFieldValue.deleteMany({where: {...key, workspaceId: ctx.workspaceId}});
      else {
        const full = {textValue: null, numberValue: null, dateValue: null, boolValue: null, optionId: null, urlValue: null, personId: null, ...row};
        await tx.cardFieldValue.upsert({where: {cardId_fieldId: key}, create: {...key, workspaceId: ctx.workspaceId, ...full}, update: full});
      }
      return finish(tx, ctx, userId, rev, 'card.field_set', {fieldId: field.id, name: field.name, cleared: clears});
    });
    return out ? c.json(out) : notFound(c, 'card');
  });

/** What the two option routes' handlers need from Hono's context (each route's own context type satisfies it). */
type OptionReq = {
  var: {db: PrismaClient; viewer: {id?: number | null}};
  req: {param: (name: string) => string};
  json: (body: unknown, status?: 403 | 404 | 409) => Response;
};

/**
 * Rename/recolour or delete a dropdown or multi-select option (deleting it takes it off every card: the FK cascades). An edit carries the body its route's validator returned (typed): this
 * helper never reads an unvalidated body (CODE-8).
 */
async function optionWrite(c: OptionReq, change: {update: {name?: string; colorHex?: string}} | 'delete') {
  const db = c.var.db;
  const userId = c.var.viewer.id!;
  const optionId = idOf(c.req.param('id'));
  const option = optionId ? await db.customFieldOption.findFirst({where: {id: optionId, field: MEMBER_OF(userId)}, select: {id: true, fieldId: true, workspaceId: true, field: {select: {boardId: true}}}}) : null;
  if (!option) return notFound(c, 'option');
  const ctx = await boardWrite(db, userId, option.field.boardId);
  if (failed(ctx)) return c.json(ctx.body, ctx.status);
  if (ctx.workspaceId !== option.workspaceId) return notFound(c, 'option');
  const patch = change === 'delete' ? null : change.update;
  const out = await atomically(db, async tx => {
    const rev = await bumpRev(tx, ctx.boardId, ctx.workspaceId);
    const where = {id: option.id, fieldId: option.fieldId, workspaceId: ctx.workspaceId};
    if (patch) await tx.customFieldOption.updateMany({where, data: patch});
    else await tx.customFieldOption.deleteMany({where});
    return {rev: String(rev)};
  });
  if (!out) return notFound(c, 'option');
  if (!patch) return c.json(out);
  const fresh = await db.customFieldOption.findFirst({where: {id: option.id, workspaceId: ctx.workspaceId}, select: {id: true, name: true, colorHex: true}});
  return fresh ? c.json({option: fresh, ...out}) : notFound(c, 'option');
}

