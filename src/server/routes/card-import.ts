import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {
  CARD_IMPORT_LIMITS,
  checkGenCard,
  checkLabels,
  checkLanes,
  checkPeople,
  IMPORT_SOURCES,
  isImportId,
  nameKey,
  type GenCard,
  type ImportSource,
} from '../../lib/card-import';
import type {ImpLabel, ImpLane} from '../../lib/trello-import';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {BOARD_LOCK_TIMEOUT, BoardGone, bumpRev} from '../board-rev';
import {seatFilter} from '../card-board-move';
import {reserveCardNumbers} from '../card-number';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {boardLimitReached, getEntitlements, MAX_CARDS_PER_LANE} from '../entitlements';
import {softCheck, softLimited} from '../soft-limit';
import {SUB_CARDS_PER_PARENT} from '../sub-cards';
import {idOf, intField, invalid, objectOf, textField, type FieldError} from '../validation';
import {boardAccess, membership, notFound, rankOf, type BoardAccess} from '../workspaces';
import {createImportBoard, IMPORT_START, type ImportMaps, own, readMeta, startRecord, StartRefused, startRefusal, type StartMeta} from '../import-start';
import {keysAtEnd} from '../position-keys';
import {boardCapReached, BOARDS_PER_HOUR, MAX_LANES, recentBoards, writeTx} from './boards';

/**
 * CSV and Jira import (roadmap item 18, docs/product/features/import-export.md). Mounted ONCE at `/` in `app.ts`.
 *
 *   POST /workspaces/:id/import/cards/dry-run   counts and people names in, "can this be imported?" out. Writes NOTHING.
 *   POST /workspaces/:id/import/cards/start     a new board (or an existing one) gets its lists and labels. Idempotent per importId.
 *   POST /boards/:id/import/cards               one chunk (1 to 40 cards, 48 KB), every card re-checked (`checkGenCard`). Idempotent.
 *
 * The browser reads the file and builds the plan (src/lib/card-import.ts); the Site API body limit is 64 KB, so only
 * small chunks come here. Same design as the Trello import (import-export.ts): the start record is an `audit_events`
 * row (`board.import_started`, `meta.source` = csv | jira), and `cards (board_id, import_id, external_id)` is unique, so a
 * retried chunk skips the cards it already made.
 *
 * People: the browser sends display NAMES (never an email; the validator refuses anything that looks like one). They are
 * matched here, lower-cased and trimmed, among the people a card on that board may name (active workspace members who
 * can see it and guests seated on it, as card-detail.ts `nameable`). A name two people share is never guessed. A new
 * board is private: at start, the matched workspace members get a seat on it so they can be assigned. The answers carry
 * COUNTS only, never who matched.
 *
 * Authorization: ids in URLs only SELECT. `membership()` / `boardAccess()` put the visitor's membership IN the query
 * (not a member, another workspace: 404); a workspace viewer or a board viewer: 403. Every write refuses the store's
 * read-only demo admin (D11) and a read-only workspace. Every query has the workspace (and board) in its `where`.
 */

const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const forbidden = (c: {json: (b: unknown, s: 403) => Response}) => c.json(problem('forbidden', 'You do not have access to this.'), 403);
const readOnly = (c: {json: (b: unknown, s: 409) => Response}) =>
  c.json(problem('workspace_read_only', 'This workspace is read-only until its plan limits are fixed.'), 409);

const STARTS_PER_HOUR = 20;
const CHUNKS_PER_HOUR = 300;
const LABELS_PER_BOARD = 50;

type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

const isSource = (v: unknown): v is ImportSource => typeof v === 'string' && (IMPORT_SOURCES as readonly string[]).includes(v);

/** `boardId` given and valid, absent/null, or wrong. */
function boardIdOf(v: unknown): number | null | false {
  if (v === undefined || v === null) return null;
  return typeof v === 'number' && Number.isSafeInteger(v) ? (idOf(String(v)) ?? false) : false;
}

/* ------------------------------------------------------------- validators */

type Counts = {cards: number; lanes: number; labels: number; maxLaneCards: number; comments: number; subCards: number};
type DryBody = {source: ImportSource; boardId: number | null; counts: Counts; laneCards: {name: string; cards: number}[]; labelNames: string[] | null; people: string[]};

const dryRunBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const errors: Record<string, FieldError> = {};
  if (!isSource(v?.source)) errors.source = {code: 'invalid', message: 'Pick a CSV or Jira file.'};
  const boardId = boardIdOf(v?.boardId);
  if (boardId === false) errors.boardId = {code: 'invalid', message: 'Choose a board.'};
  const c0 = objectOf(v?.counts);
  const counts: Record<string, number> = {};
  const caps: Record<keyof Counts, number> = {cards: 100_000, lanes: 1000, labels: 1000, maxLaneCards: 100_000, comments: 1_000_000, subCards: 100_000};
  for (const key of Object.keys(caps) as (keyof Counts)[]) {
    const n = intField(c0?.[key], 0, caps[key]);
    if (n.ok) counts[key] = n.value;
    else errors[`counts.${key}`] = n.error;
  }
  const lanes = Array.isArray(v?.laneCards) && v.laneCards.length <= CARD_IMPORT_LIMITS.lanes ? v.laneCards : null;
  const laneCards: {name: string; cards: number}[] = [];
  for (const l of lanes ?? []) {
    const o = objectOf(l);
    const name = textField(o?.name, 1, CARD_IMPORT_LIMITS.laneName);
    const n = intField(o?.cards, 0, 100_000);
    if (!name.ok || !n.ok) {
      errors.laneCards = {code: 'invalid', message: 'The lists are not valid.'};
      break;
    }
    laneCards.push({name: name.value, cards: n.value});
  }
  if (!lanes) errors.laneCards = {code: 'invalid', message: 'The lists are not valid.'};
  // Optional (a tab opened before this field existed sends counts only): the names decide what an existing board lacks.
  let labelNames: string[] | null = null;
  if (v?.labelNames !== undefined) {
    const parsed = Array.isArray(v.labelNames) && v.labelNames.length <= CARD_IMPORT_LIMITS.labels ? v.labelNames.map(n => textField(n, 1, CARD_IMPORT_LIMITS.labelName)) : null;
    if (parsed?.every(n => n.ok)) labelNames = parsed.map(n => (n as {value: string}).value);
    else errors.labelNames = {code: 'invalid', message: 'The labels are not valid.'};
  }
  const people = checkPeople(v?.people);
  if (!people.ok) errors.people = {code: 'invalid', message: 'The people names are not valid.'};
  if (Object.keys(errors).length) return invalid(c, errors);
  return {source: v!.source as ImportSource, boardId: boardId as number | null, counts: counts as Counts, labelNames, laneCards, people: (people as {value: string[]}).value} satisfies DryBody;
});

type StartBody = {importId: string; source: ImportSource; boardId: number | null; name: string; lanes: ImpLane[]; labels: ImpLabel[]; people: string[]; totalCards: number};

const startBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const errors: Record<string, FieldError> = {};
  if (!isImportId(v?.importId)) errors.importId = {code: 'invalid', message: 'Start the import again.'};
  if (!isSource(v?.source)) errors.source = {code: 'invalid', message: 'Pick a CSV or Jira file.'};
  const boardId = boardIdOf(v?.boardId);
  if (boardId === false) errors.boardId = {code: 'invalid', message: 'Choose a board.'};
  let name = '';
  if (boardId === null) {
    const n = textField(v?.name, 1, CARD_IMPORT_LIMITS.name);
    if (n.ok) name = n.value;
    else errors.name = n.error;
  }
  const lanes = checkLanes(v?.lanes);
  if (!lanes.ok || lanes.value.length > CARD_IMPORT_LIMITS.lanes) errors.lanes = {code: 'invalid', message: 'The lists are not valid.'};
  const labels = checkLabels(v?.labels);
  if (!labels.ok) errors.labels = {code: 'invalid', message: 'The labels are not valid.'};
  const people = checkPeople(v?.people);
  if (!people.ok) errors.people = {code: 'invalid', message: 'The people names are not valid.'};
  const total = intField(v?.totalCards, 1, CARD_IMPORT_LIMITS.cards);
  if (!total.ok) errors.totalCards = total.error;
  if (Object.keys(errors).length) return invalid(c, errors);
  return {
    importId: v!.importId as string,
    source: v!.source as ImportSource,
    boardId: boardId as number | null,
    name,
    lanes: (lanes as {value: ImpLane[]}).value,
    labels: (labels as {value: ImpLabel[]}).value,
    people: (people as {value: string[]}).value,
    totalCards: (total as {value: number}).value,
  } satisfies StartBody;
});

type ChunkBody = {importId: string; cards: GenCard[]};

const chunkBody = validator('json', (value, c) => {
  const v = objectOf(value);
  if (!isImportId(v?.importId)) return invalid(c, {importId: {code: 'invalid', message: 'Start the import again.'}});
  if (!Array.isArray(v?.cards) || v.cards.length < 1 || v.cards.length > CARD_IMPORT_LIMITS.chunkCards) {
    return invalid(c, {cards: {code: 'out_of_range', message: `Send 1 to ${CARD_IMPORT_LIMITS.chunkCards} cards at a time.`}});
  }
  const cards: GenCard[] = [];
  const seen = new Set<string>();
  for (const raw of v.cards) {
    const checked = checkGenCard(raw);
    if (!checked.ok) return invalid(c, {cards: {code: 'invalid', message: 'A card in this chunk is not valid.'}});
    if (seen.has(checked.value.ext)) return invalid(c, {cards: {code: 'invalid', message: 'A card is repeated in this chunk.'}});
    seen.add(checked.value.ext);
    cards.push(checked.value);
  }
  return {importId: v.importId as string, cards} satisfies ChunkBody;
});

/* ------------------------------------------------------------------ people */

/** SQL: the people a card on this board may name (card-detail.ts `nameable`): ONE place for the rule's inputs. */
const boardPeople = (access: BoardAccess, boardId: number, viewerId: number) =>
  access.inbox
    ? Prisma.sql`SELECT ${viewerId}::int AS user_id`
    : Prisma.sql`
        SELECT m.user_id FROM workspace_members m WHERE m.workspace_id = ${access.workspaceId}
          ${seatFilter({visibility: access.visibility, boardId, inboxOf: null, guest: access.guest})}
        UNION SELECT g.user_id FROM board_members g WHERE g.board_id = ${boardId}`;

/** SQL: everyone in the workspace (a NEW private board seats the ones matched). */
const workspacePeople = (workspaceId: number) => Prisma.sql`SELECT m.user_id FROM workspace_members m WHERE m.workspace_id = ${workspaceId}`;

type Match = {key: string; id: number; n: number; role: string | null; allowed: boolean};

/**
 * Name keys → the ONE active person with that name among `people` (ambiguous names are left out). One query. `allowed`:
 * only these may be named, but the name must still be the only one among ALL of `people` (a new board's chunk: a name
 * two members share stays ambiguous even when only one of them can see the private board).
 */
async function matchNames(db: PrismaClient | Tx, people: Prisma.Sql, workspaceId: number, names: readonly string[], allowed?: Prisma.Sql) {
  const keys = [...new Set(names.map(nameKey))];
  const out = {ids: new Map<string, number>(), roles: new Map<number, string>(), ambiguous: 0};
  if (keys.length === 0) return out;
  const rows = await db.$queryRaw<Match[]>`
    SELECT lower(btrim(u.name)) AS key, min(u.id)::int AS id, count(*)::int AS n,
           min((SELECT wm.role FROM workspace_members wm WHERE wm.workspace_id = ${workspaceId} AND wm.user_id = u.id)) AS role,
           bool_and(${allowed ? Prisma.sql`u.id IN (${allowed})` : Prisma.sql`true`}) AS allowed
    FROM (${people}) p JOIN users u ON u.id = p.user_id
    WHERE u.status = 'active' AND lower(btrim(u.name)) = ANY(${keys}::text[])
    GROUP BY 1
    LIMIT ${keys.length}::int`;
  for (const r of rows) {
    if (r.n > 1) out.ambiguous++;
    else if (r.allowed) {
      out.ids.set(r.key, r.id);
      if (r.role) out.roles.set(r.id, r.role);
    }
  }
  return out;
}

/** The board, when the import goes into an existing one: write on it, live, of THIS workspace. A refusal is the answer. */
async function targetBoard(db: PrismaClient, userId: number, workspaceId: number, boardId: number) {
  const access = await boardAccess(db, boardId, userId);
  if (!access || access.workspaceId !== workspaceId) return {status: 404 as const, body: problem('not_found', 'No such board.')};
  if (!access.canWrite) return {status: 403 as const, body: problem('forbidden', 'You do not have access to this.')};
  if (access.archived) return {status: 409 as const, body: problem('board_archived', 'This board is archived.')};
  return {access};
}

/* ----------------------------------------------------------------- routes */

class TooManyCards extends Error {}
class LaneFull extends Error {}
class UnknownLane extends Error {}
class ChunkLimited extends Error {}

export const cardImportRoutes = new Hono()
  /* ------------------------------------------------------------ dry run */
  .post('/workspaces/:id/import/cards/dry-run', dryRunBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const workspaceId = idOf(c.req.param('id'));
    if (!workspaceId) return notFound(c);
    const member = await membership(db, workspaceId, userId);
    if (!member) return notFound(c);
    if (rankOf(member.role) < 2) return forbidden(c);
    const body = c.req.valid('json') as DryBody;
    let access: BoardAccess | null = null;
    if (body.boardId) {
      const t = await targetBoard(db, userId, workspaceId, body.boardId);
      if ('status' in t) return c.json(t.body, t.status);
      access = t.access;
    }
    const people = access ? boardPeople(access, body.boardId!, userId) : workspacePeople(workspaceId);
    // Side by side: the plan, the rate (new board), the board's open lists and labels (existing board), the names.
    const [ent, recent, lanes, labels, matched] = await Promise.all([
      getEntitlements(db, workspaceId),
      access ? Promise.resolve(0) : recentBoards(db, workspaceId, userId),
      access ? db.lane.findMany({where: {workspaceId, boardId: body.boardId!, archivedAt: null}, take: MAX_LANES, select: {name: true, cardCount: true}}) : Promise.resolve([]),
      access ? db.label.findMany({where: {workspaceId, boardId: body.boardId!}, take: LABELS_PER_BOARD, select: {name: true}}) : Promise.resolve([]),
      matchNames(db, people, workspaceId, body.people),
    ]);
    const n = body.counts;
    const problems: {code: string; limit?: number; value?: number}[] = [];
    if (ent?.readOnly) problems.push({code: 'read_only'});
    if (!access && recent >= BOARDS_PER_HOUR) problems.push({code: 'board_rate_limited', limit: BOARDS_PER_HOUR});
    if (n.cards === 0) problems.push({code: 'empty'});
    if (n.cards > CARD_IMPORT_LIMITS.cards) problems.push({code: 'too_many_cards', limit: CARD_IMPORT_LIMITS.cards, value: n.cards});
    const laneByName = new Map(lanes.map(l => [nameKey(l.name), l.cardCount]));
    const newLanes = access ? body.laneCards.filter(l => !laneByName.has(nameKey(l.name))).length : n.lanes;
    if (lanes.length + newLanes > CARD_IMPORT_LIMITS.lanes) problems.push({code: 'too_many_lanes', limit: CARD_IMPORT_LIMITS.lanes, value: lanes.length + newLanes});
    // An existing board's labels are matched by name, as at start; without the names, only a board already full is known.
    const haveLabels = new Set(labels.map(l => nameKey(l.name)));
    const newLabels = !access ? n.labels : body.labelNames ? new Set(body.labelNames.map(nameKey).filter(k => !haveLabels.has(k))).size : labels.length >= LABELS_PER_BOARD ? n.labels : 0;
    if (newLabels > 0 && labels.length + newLabels > LABELS_PER_BOARD) problems.push({code: 'too_many_labels', limit: LABELS_PER_BOARD, value: labels.length + newLabels});
    const laneList = body.laneCards;
    const fullest = access ? Math.max(0, ...laneList.map(l => (laneByName.get(nameKey(l.name)) ?? 0) + l.cards)) : n.maxLaneCards;
    if (fullest > MAX_CARDS_PER_LANE) problems.push({code: 'lane_full', limit: MAX_CARDS_PER_LANE, value: fullest});
    return c.json({
      canImport: problems.length === 0,
      problems,
      limits: {cards: CARD_IMPORT_LIMITS.cards, lanes: CARD_IMPORT_LIMITS.lanes, labels: LABELS_PER_BOARD, cardsPerLane: MAX_CARDS_PER_LANE, chunkCards: CARD_IMPORT_LIMITS.chunkCards},
      counts: n,
      // Counts only: never who matched.
      people: {total: body.people.length, matched: matched.ids.size, ambiguous: matched.ambiguous, unmatched: body.people.length - matched.ids.size},
    });
  })

  /* -------------------------------------------------------------- start */
  .post('/workspaces/:id/import/cards/start', startBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const workspaceId = idOf(c.req.param('id'));
    if (!workspaceId) return notFound(c);
    const body = c.req.valid('json') as StartBody;
    // Side by side: the membership, the demo role, and this person's own record of this key (the actor is in its where).
    const [member, demo, earlier] = await Promise.all([membership(db, workspaceId, userId), isDemoViewer(c), startRecord(db, userId, body.importId)]);
    if (!member) return notFound(c);
    if (rankOf(member.role) < 2) return forbidden(c);
    if (demo) return refuseDemo(c);

    // A retry of a start that already worked answers the same board, without the checks that would now fail (rate, plan).
    if (earlier) {
      const resumed = readMeta(earlier.meta);
      if (!resumed || resumed.workspaceId !== workspaceId || resumed.source !== body.source) return c.json(problem('import_id_used', 'That import key belongs to another import.'), 409);
      const access = await boardAccess(db, resumed.boardId, userId);
      if (!access || access.workspaceId !== workspaceId) return notFound(c, 'board');
      return c.json({board: {id: resumed.boardId}, lanes: resumed.lanes, labels: resumed.labels, resumed: true});
    }

    const [target, ent] = await Promise.all([body.boardId ? targetBoard(db, userId, workspaceId, body.boardId) : null, getEntitlements(db, workspaceId)]);
    if (target && 'status' in target) return c.json(target.body, target.status);
    const access: BoardAccess | null = target ? target.access : null;
    if (ent?.readOnly) return readOnly(c);
    // A new board's hourly cap is decided inside the transaction, under the per-user lock.
    if (access && (await softLimited(userId, 'import-start', STARTS_PER_HOUR, 3600))) {
      c.header('Retry-After', '600');
      return c.json(problem('rate_limited', 'You started many imports in the last hour. Try again later.'), 429);
    }
    // The people of a new board are matched among the whole workspace (they get a seat); of an existing board, among its people.
    const matched = await matchNames(db, access ? boardPeople(access, body.boardId!, userId) : workspacePeople(workspaceId), workspaceId, body.people);

    try {
      const out = await writeTx(db, async tx => {
        // Two starts with one key queue here; the second finds the first one's record and changes nothing.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${userId}::int, hashtext(${body.importId}))`;
        const again = await startRecord(tx, userId, body.importId);
        const againMeta = again ? readMeta(again.meta) : null;
        if (againMeta) return {meta: againMeta, resumed: true};
        const made = access ? await intoBoard(tx, workspaceId, userId, body.boardId!, body) : await newBoard(tx, workspaceId, userId, body, ent?.limits.maxBoards ?? null, matched);
        const meta: StartMeta = {source: body.source, workspaceId, boardId: made.boardId, totalCards: body.totalCards, lanes: made.lanes, labels: made.labels, ...(access ? {} : {newBoard: true})};
        await tx.auditEvent.create({
          data: {actorUserId: userId, action: IMPORT_START, targetType: 'import', targetId: body.importId, meta: meta as unknown as Prisma.InputJsonObject},
          select: {id: true},
        });
        // A new board's own activity row, as the Trello import; an existing board gets one `card.created` per card (chunks).
        if (!access) await tx.activity.create({data: {workspaceId, boardId: made.boardId, actorId: userId, kind: 'board.created', meta: {name: body.name, imported: true}}});
        return {meta, resumed: false};
      });
      return c.json({board: {id: out.meta.boardId}, lanes: out.meta.lanes, labels: out.meta.labels, resumed: out.resumed}, out.resumed ? 200 : 201);
    } catch (error) {
      if (error instanceof StartRefused) return startRefusal(c, error.reason, ent?.limits.maxBoards ?? 0, {lanes: MAX_LANES, labels: LABELS_PER_BOARD});
      throw error;
    }
  })

  /* -------------------------------------------------------------- chunk */
  .post('/boards/:id/import/cards', chunkBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const boardId = idOf(c.req.param('id'));
    if (!boardId) return notFound(c, 'board');
    const [access, demo] = await Promise.all([boardAccess(db, boardId, userId), isDemoViewer(c)]);
    if (!access) return notFound(c, 'board');
    if (!access.canWrite) return forbidden(c);
    if (demo) return refuseDemo(c);
    if (access.archived) return c.json(problem('board_archived', 'This board is archived.'), 409);
    const {workspaceId} = access;
    const body = c.req.valid('json') as ChunkBody;
    // Side by side: the hourly chunk budget, the plan, this person's import record (key of another board or person: 404).
    const [limit, ent, record] = await Promise.all([
      softCheck(userId, 'import-chunk', CHUNKS_PER_HOUR, 3600),
      getEntitlements(db, workspaceId),
      startRecord(db, userId, body.importId),
    ]);
    if (ent?.readOnly) return readOnly(c);
    const meta = record ? readMeta(record.meta) : null;
    if (!meta || meta.boardId !== boardId || meta.workspaceId !== workspaceId || !isSource(meta.source)) return notFound(c, 'import');
    const names = body.cards.flatMap(card => card.people);
    const nameable = boardPeople(access, boardId, userId);
    // A new board's names were matched among the whole workspace at start: the same people decide here who is ambiguous.
    const people = !names.length ? null
      : meta.newBoard ? await matchNames(db, Prisma.sql`${workspacePeople(workspaceId)} UNION ${nameable}`, workspaceId, names, nameable)
      : await matchNames(db, nameable, workspaceId, names);

    let result: {created: number; skipped: number; unlinked: number; rev: bigint};
    try {
      result = await writeTx(db, async tx => {
        const exts = body.cards.map(card => card.ext);
        const known = await tx.card.findMany({where: {boardId, importId: body.importId, externalId: {in: exts}}, select: {externalId: true}, take: exts.length});
        const have = new Set(known.map(k => k.externalId));
        const fresh = body.cards.filter(card => !have.has(card.ext));
        if (!fresh.length) return {created: 0, skipped: body.cards.length, unlinked: 0, rev: access.rev};
        if (limit.limited) throw new ChunkLimited();
        const rev = await bumpRev(tx, boardId, workspaceId);
        // Cards this import made so far: a bounded count (at most the announced total + 1 rows, unique index (board_id, import_id, external_id)).
        const [{n: already}] = await tx.$queryRaw<{n: number}[]>`
          SELECT count(*)::int AS n FROM (SELECT 1 FROM cards WHERE board_id = ${boardId} AND import_id = ${body.importId} LIMIT ${meta.totalCards + 1}) t`;
        if (already + fresh.length > meta.totalCards) throw new TooManyCards();
        if (fresh.some(card => own(meta.lanes, card.lane) === undefined)) throw new UnknownLane();

        const laneIds = [...new Set(fresh.map(card => own(meta.lanes, card.lane)!))];
        const lasts = await tx.$queryRaw<{lane_id: number; last: string}[]>`
          SELECT lane_id, max(position COLLATE "C") AS last FROM cards
          WHERE workspace_id = ${workspaceId} AND board_id = ${boardId} AND archived_at IS NULL AND lane_id IN (${Prisma.join(laneIds)})
          GROUP BY lane_id`;
        const lastOf = new Map<number, string>(lasts.map(r => [r.lane_id, r.last]));
        const keyOf = new Map<string, string>();
        for (const laneId of laneIds) {
          const inLane = fresh.filter(card => own(meta.lanes, card.lane) === laneId);
          keysAtEnd(lastOf.get(laneId) ?? null, inLane.length).forEach((key, i) => keyOf.set(inLane[i]!.ext, key));
        }
        const now = new Date();
        const firstNumber = await reserveCardNumbers(tx, boardId, workspaceId, fresh.length);
        const created = await tx.card.createManyAndReturn({
          data: fresh.map((card, i) => ({
            number: firstNumber + i,
            boardId,
            laneId: own(meta.lanes, card.lane)!,
            workspaceId,
            title: card.title,
            descriptionMd: card.desc,
            position: keyOf.get(card.ext)!,
            priority: card.priority,
            dueDate: card.due ? new Date(`${card.due}T00:00:00.000Z`) : null,
            completedAt: card.done ? now : null,
            commentCount: card.comments.length,
            updatedRev: rev,
            importId: body.importId,
            externalId: card.ext,
            createdBy: userId,
          })),
          skipDuplicates: true,
          select: {id: true, externalId: true, laneId: true},
        });
        const byExt = new Map(fresh.map(card => [card.ext, card]));
        const made = created.flatMap(row => {
          const card = byExt.get(row.externalId ?? '');
          return card ? [{id: row.id, laneId: row.laneId, card}] : [];
        });

        const perLane = new Map<number, number>();
        for (const m of made) perLane.set(m.laneId, (perLane.get(m.laneId) ?? 0) + 1);
        if (perLane.size) {
          const bumped = await tx.$queryRaw<{id: number}[]>`
            UPDATE lanes l SET card_count = l.card_count + v.n, updated_rev = ${rev}
            FROM (VALUES ${Prisma.join([...perLane].map(([id, n]) => Prisma.sql`(${id}::int, ${n}::int)`))}) AS v(id, n)
            WHERE l.id = v.id AND l.board_id = ${boardId} AND l.workspace_id = ${workspaceId} AND l.card_count + v.n <= ${MAX_CARDS_PER_LANE}::int
            RETURNING l.id`;
          if (bumped.length !== perLane.size) throw new LaneFull();
        }

        const cardLabels = made.flatMap(m => m.card.labels.flatMap(ext => (own(meta.labels, ext) === undefined ? [] : [{cardId: m.id, labelId: own(meta.labels, ext)!}])));
        if (cardLabels.length) await tx.cardLabel.createMany({data: cardLabels, skipDuplicates: true});

        // People matched by name among the board's people (read before the transaction); the assigned follow the card.
        if (people) {
          const members = made.flatMap(m => [...new Set(m.card.people.flatMap(n => (people.ids.has(nameKey(n)) ? [people.ids.get(nameKey(n))!] : [])))].map(u => ({cardId: m.id, userId: u})));
          if (members.length) {
            await tx.cardMember.createMany({data: members.map(r => ({...r, workspaceId})), skipDuplicates: true});
            await tx.cardWatcher.createMany({data: members, skipDuplicates: true});
          }
        }

        const comments = made.flatMap(m =>
          m.card.comments.map(cm => ({
            cardId: m.id,
            workspaceId,
            // The importer owns the row; the text says who wrote it at the source. Nobody is impersonated.
            authorId: userId,
            bodyMd: `Originally by ${cm.by}${cm.at ? ` on ${cm.at.slice(0, 10)}` : ''}:\n\n${cm.text}`.slice(0, 5000),
            ...(cm.at ? {createdAt: new Date(Math.min(Date.parse(cm.at), now.getTime()))} : {}),
          }))
        );
        if (comments.length) await tx.comment.createMany({data: comments});

        const unlinked = await linkParents(tx, workspaceId, boardId, body.importId, made, rev);

        await tx.activity.createMany({
          data: made.map(m => ({workspaceId, boardId, cardId: m.id, actorId: userId, kind: 'card.created', meta: {title: m.card.title, imported: true}})),
        });
        return {created: made.length, skipped: body.cards.length - made.length, unlinked, rev};
      });
    } catch (err) {
      if (err instanceof ChunkLimited) return c.json(problem('rate_limited', 'You imported a lot in the last hour. Try again later.'), 429);
      if (err instanceof TooManyCards) return c.json(problem('import_too_large', 'This import holds more cards than it announced.'), 409);
      if (err instanceof LaneFull) return c.json(problem('lane_card_limit', `A list holds up to ${MAX_CARDS_PER_LANE} cards.`), 409);
      if (err instanceof UnknownLane) return invalid(c, {cards: {code: 'invalid', message: 'A card names a list that is not in this import.'}});
      throw err;
    }
    if (result.created > 0) await limit.record();
    return c.json({created: result.created, skipped: result.skipped, unlinked: result.unlinked, rev: String(result.rev)});
  });

/* ---------------------------------------------------------------- helpers */

/** A new private board; the matched workspace members get a seat (owners and admins see every board already). */
async function newBoard(
  tx: Tx, workspaceId: number, userId: number, body: StartBody, maxBoards: number | null,
  matched: {ids: Map<string, number>; roles: Map<number, string>}
): Promise<ImportMaps> {
  if (await boardCapReached(tx, workspaceId, userId)) throw new StartRefused('rate');
  if (maxBoards !== null && (await boardLimitReached(tx, workspaceId, maxBoards))) throw new StartRefused('board_limit');
  const seats = [...new Set(matched.ids.values())]
    .filter(id => id !== userId && matched.roles.has(id) && matched.roles.get(id) !== 'owner' && matched.roles.get(id) !== 'admin')
    .map(id => ({userId: id, role: matched.roles.get(id) === 'viewer' ? 'viewer' : 'member'}));
  return createImportBoard(tx, {workspaceId, userId, name: body.name, lanes: body.lanes, labels: body.labels, seats});
}

/**
 * An existing board: lists and labels matched by name (open lists only), the rest made at the end, each with its
 * activity row. The board's row is locked first; its rev goes up only when something is made.
 */
async function intoBoard(tx: Tx, workspaceId: number, userId: number, boardId: number, body: StartBody): Promise<ImportMaps> {
  const live = await tx.$queryRaw<{id: number}[]>`
    WITH lt AS (SELECT set_config('lock_timeout', ${BOARD_LOCK_TIMEOUT}, true))
    SELECT id FROM boards WHERE id = ${boardId} AND workspace_id = ${workspaceId} AND EXISTS (SELECT 1 FROM lt) FOR UPDATE`;
  if (!live.length) throw new BoardGone();
  const [lanes, labels] = await Promise.all([
    tx.lane.findMany({where: {workspaceId, boardId, archivedAt: null}, orderBy: [{position: 'asc'}, {id: 'asc'}], take: MAX_LANES, select: {id: true, name: true, position: true}}),
    tx.label.findMany({where: {workspaceId, boardId}, orderBy: {id: 'asc'}, take: LABELS_PER_BOARD, select: {id: true, name: true}}),
  ]);
  const laneByName = new Map<string, number>();
  for (const l of lanes) if (!laneByName.has(nameKey(l.name))) laneByName.set(nameKey(l.name), l.id);
  const labelByName = new Map<string, number>();
  for (const l of labels) if (!labelByName.has(nameKey(l.name))) labelByName.set(nameKey(l.name), l.id);
  const newLanes = body.lanes.filter(l => !laneByName.has(nameKey(l.name)));
  const newLabels = body.labels.filter(l => !labelByName.has(nameKey(l.name)));
  if (lanes.length + newLanes.length > MAX_LANES) throw new StartRefused('lane_limit');
  if (labels.length + newLabels.length > LABELS_PER_BOARD) throw new StartRefused('label_limit');
  if (newLanes.length || newLabels.length) {
    const rev = await bumpRev(tx, boardId, workspaceId);
    const activity: Prisma.ActivityCreateManyInput[] = [];
    if (newLanes.length) {
      const keys = keysAtEnd(lanes[lanes.length - 1]?.position ?? null, newLanes.length);
      const made = await tx.lane.createManyAndReturn({
        data: newLanes.map((l, i) => ({boardId, workspaceId, name: l.name, position: keys[i]!, updatedRev: rev})),
        select: {id: true, position: true},
      });
      const byKey = new Map(made.map(l => [l.position, l.id]));
      newLanes.forEach((l, i) => {
        laneByName.set(nameKey(l.name), byKey.get(keys[i]!)!);
        activity.push({workspaceId, boardId, actorId: userId, kind: 'lane.created', meta: {name: l.name}});
      });
    }
    if (newLabels.length) {
      const made = await tx.label.createManyAndReturn({data: newLabels.map(l => ({boardId, workspaceId, name: l.name, colorHex: l.color})), select: {id: true}});
      const ids = made.map(l => l.id).sort((a, b) => a - b);
      newLabels.forEach((l, i) => {
        labelByName.set(nameKey(l.name), ids[i]!);
        activity.push({workspaceId, boardId, actorId: userId, kind: 'label.created', meta: {labelId: ids[i]!}});
      });
    }
    await tx.activity.createMany({data: activity});
  }
  const laneMap: Record<string, number> = Object.create(null);
  for (const l of body.lanes) laneMap[l.ext] = laneByName.get(nameKey(l.name))!;
  const labelMap: Record<string, number> = Object.create(null);
  for (const l of body.labels) labelMap[l.ext] = labelByName.get(nameKey(l.name))!;
  return {boardId, lanes: laneMap, labels: labelMap};
}

/**
 * Sub-cards (Jira sub-tasks): each new card that names a parent of the SAME import on this board becomes its sub-card,
 * one level only (sub-cards.ts rules): the parent must have no parent itself and not be a child in this chunk, and holds
 * at most SUB_CARDS_PER_PARENT sub-cards (archived ones count, as in sub-cards.ts). Anything else stays a plain card (counted in `unlinked`). Two statements.
 */
async function linkParents(tx: Tx, workspaceId: number, boardId: number, importId: string, made: {id: number; card: GenCard}[], rev: bigint): Promise<number> {
  const children = made.filter(m => m.card.parent !== null);
  if (!children.length) return 0;
  const parentExts = [...new Set(children.map(m => m.card.parent!))];
  const parents = await tx.$queryRaw<{id: number; ext: string; parent: number | null; subs: number}[]>`
    SELECT c.id, c.external_id AS ext, c.parent_card_id AS parent,
           (SELECT count(*)::int FROM cards s WHERE s.parent_card_id = c.id AND s.workspace_id = ${workspaceId}) AS subs
    FROM cards c
    WHERE c.workspace_id = ${workspaceId} AND c.board_id = ${boardId} AND c.import_id = ${importId} AND c.external_id = ANY(${parentExts}::text[])
    LIMIT ${parentExts.length}::int`;
  const childIds = new Set(children.map(m => m.id));
  const byExt = new Map(parents.filter(p => p.parent === null && !childIds.has(p.id)).map(p => [p.ext, {id: p.id, room: SUB_CARDS_PER_PARENT - p.subs}]));
  const pairs: Prisma.Sql[] = [];
  for (const m of children) {
    const p = byExt.get(m.card.parent!);
    if (!p || p.room <= 0) continue;
    p.room--;
    pairs.push(Prisma.sql`(${m.id}::int, ${p.id}::int)`);
  }
  if (pairs.length) {
    await tx.$executeRaw`
      UPDATE cards c SET parent_card_id = v.p, updated_rev = ${rev}
      FROM (VALUES ${Prisma.join(pairs)}) AS v(c, p)
      WHERE c.id = v.c AND c.board_id = ${boardId} AND c.workspace_id = ${workspaceId}`;
  }
  return children.length - pairs.length;
}
