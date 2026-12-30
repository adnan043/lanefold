import {Hono, type Context} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';
import {generateKeyBetween} from 'fractional-indexing';

import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {bumpRev} from '../board-rev';
import {
  checkCard,
  checkLabels,
  checkLanes,
  IMPORT_LIMITS,
  isImportId,
  type ImpCard,
  type ImpLabel,
  type ImpLane,
} from '../../lib/trello-import';
import {audit} from '../../platform/auth';
import type {Viewer} from '../../platform/types';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {reserveCardNumbers} from '../card-number';
import {boardLimitMessage, boardLimitReached, getEntitlements, MAX_CARDS_PER_LANE} from '../entitlements';
import {softCheck, softLimited} from '../soft-limit';
import {CSV_COLUMNS, csvRow, safeFileBase} from '../export-format';
import {invalid, idOf, intField, objectOf, textField, type FieldError} from '../validation';
import {boardAccess, membership, notFound, rankOf} from '../workspaces';
import {writeTx} from './boards';

/**
 * Phase 8: import from a Trello export, export to JSON and CSV (docs/product/SPEC.md §5b). Mounted ONCE at `/` in `app.ts`.
 *
 *   POST /workspaces/:id/import/trello/dry-run   counts in, "can this be imported?" out (member and up). Writes NOTHING.
 *   POST /workspaces/:id/import/trello/start     create the board, its lanes and labels (member and up). Idempotent per `importId`.
 *   POST /boards/:id/import/trello/cards         one chunk (1 to 40 cards, 48 KB) with checklists, comments, links. Idempotent.
 *   GET  /boards/:id/export.json                 the whole board, streamed (board admin / workspace admin)
 *   GET  /boards/:id/export.csv                  one row per card, streamed, formula-safe (board admin / workspace admin)
 *   GET  /boards/:id/export.{json,csv}?cursor=   the same, ONE page of EXPORT_PAGE_CARDS cards (`cursor=start` first),
 *                                                for the browser to assemble (SPEC §5b; DATA-6): see `exportResponse`.
 *
 * The browser parses the Trello file (the Site API body limit is 64 KB, so nothing big goes through the API),
 * shows the dry run, then sends the chunks. Every chunk is re-validated here with the same strict rules
 * (`src/lib/trello-import.ts`). No new table: the import key lives in an `audit_events` row (`target = import:<importId>`,
 * `meta` = the board id and the external-id to row-id maps), and `cards (board_id, import_id, external_id)` is unique,
 * so a retried chunk skips the cards it already made. Comments are written as the IMPORTING user's comments with the
 * original author named in the text (nobody is impersonated); no one's email address is read or written.
 * Attachments are links only: nothing is downloaded.
 *
 * Authorization: ids in URLs only SELECT. `membership()` / `boardAccess()` put the visitor's workspace membership IN
 * their query (not a member: 404). Export asks `canAdmin` (board admins and workspace owners/admins); a seat below: 403.
 */

export const IMPORT_START = 'board.import_started';
export const BOARDS_PER_HOUR = 20;
const EXPORTS_PER_HOUR = 20;
/**
 * Largest export in ONE answer without a cursor: more cards stop the stream and say `truncated` (the browser then pages
 * with `?cursor=`). Kept small enough that one answer stays well inside the Worker's limits (DATA-6).
 */
export const EXPORT_CARD_CAP = 2000;
/** Cards per page with `?cursor=`: a 10,000-card board is ten answers the browser assembles. */
export const EXPORT_PAGE_CARDS = 1000;
/** Pages one person may read an hour (the first page of each export also counts against EXPORTS_PER_HOUR). */
const EXPORT_PAGES_PER_HOUR = 300;
/** Cards per batch: one round trip each (children read beside the next batch's cards). */
const EXPORT_BATCH = 250;
const EXPORT_COMMENTS_PER_CARD = 200;

const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const forbidden = (c: {json: (b: unknown, s: 403) => Response}) => c.json(problem('forbidden', 'You do not have access to this.'), 403);
const readOnly = (c: {json: (b: unknown, s: 409) => Response}) =>
  c.json(problem('workspace_read_only', 'This workspace is read-only until its plan limits are fixed.'), 409);

type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];


export function keysAtEnd(last: string | null, n: number): string[] {
  const keys: string[] = [];
  let prev = last;
  for (let i = 0; i < n; i++) {
    prev = generateKeyBetween(prev, null);
    keys.push(prev);
  }
  return keys;
}

/** Boards this person created in this workspace in the last hour (bounded read). */
export async function recentBoards(db: PrismaClient, workspaceId: number, userId: number): Promise<number> {
  const rows = await db.board.findMany({
    where: {workspaceId, createdBy: userId, createdAt: {gt: new Date(Date.now() - 3_600_000)}},
    select: {id: true},
    take: BOARDS_PER_HOUR,
  });
  return rows.length;
}

/* ------------------------------------------------------------- validators */

type DryRunCounts = {lanes: number; labels: number; cards: number; maxLaneCards: number; checklists: number; comments: number};
const dryRunBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const errors: Record<string, FieldError> = {};
  const out: Record<string, number> = {};
  const caps: Record<string, number> = {lanes: 1000, labels: 1000, cards: 100_000, maxLaneCards: 100_000, checklists: 1_000_000, comments: 1_000_000};
  for (const key of Object.keys(caps)) {
    const n = intField(v?.[key], 0, caps[key]!);
    if (n.ok) out[key] = n.value;
    else errors[key] = n.error;
  }
  if (Object.keys(errors).length) return invalid(c, errors);
  return out as DryRunCounts;
});

type StartBody = {importId: string; name: string; lanes: ImpLane[]; labels: ImpLabel[]; totalCards: number};
const startBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const errors: Record<string, FieldError> = {};
  if (!isImportId(v?.importId)) errors.importId = {code: 'invalid', message: 'Start the import again.'};
  const name = textField(v?.name, 1, IMPORT_LIMITS.name);
  if (!name.ok) errors.name = name.error;
  const lanes = checkLanes(v?.lanes);
  if (!lanes.ok) errors.lanes = {code: 'invalid', message: 'The lists are not valid.'};
  const labels = checkLabels(v?.labels);
  if (!labels.ok) errors.labels = {code: 'invalid', message: 'The labels are not valid.'};
  const total = intField(v?.totalCards, 0, IMPORT_LIMITS.cards);
  if (!total.ok) errors.totalCards = total.error;
  if (Object.keys(errors).length) return invalid(c, errors);
  return {
    importId: v!.importId as string,
    name: (name as {value: string}).value,
    lanes: (lanes as {value: ImpLane[]}).value,
    labels: (labels as {value: ImpLabel[]}).value,
    totalCards: (total as {value: number}).value,
  } satisfies StartBody;
});

type ChunkBody = {importId: string; cards: ImpCard[]};
const IMPORT_CHUNKS_PER_HOUR = 300;

const chunkBody = validator('json', (value, c) => {
  const v = objectOf(value);
  if (!isImportId(v?.importId)) return invalid(c, {importId: {code: 'invalid', message: 'Start the import again.'}});
  if (!Array.isArray(v?.cards) || v.cards.length < 1 || v.cards.length > IMPORT_LIMITS.chunkCards) {
    return invalid(c, {cards: {code: 'out_of_range', message: `Send 1 to ${IMPORT_LIMITS.chunkCards} cards at a time.`}});
  }
  const cards: ImpCard[] = [];
  const seen = new Set<string>();
  for (const raw of v.cards) {
    const checked = checkCard(raw);
    if (!checked.ok) return invalid(c, {cards: {code: 'invalid', message: 'A card in this chunk is not valid.'}});
    if (seen.has(checked.value.ext)) return invalid(c, {cards: {code: 'invalid', message: 'A card is repeated in this chunk.'}});
    seen.add(checked.value.ext);
    cards.push(checked.value);
  }
  return {importId: v.importId as string, cards} satisfies ChunkBody;
});

/* ---------------------------------------------------------- import record */

export type StartMeta = {source?: string; workspaceId: number; boardId: number; totalCards: number; lanes: Record<string, number>; labels: Record<string, number>};

/** A map lookup that only sees the map's OWN keys: an export can name a lane `constructor` or `__proto__`. */
export const own = (map: Record<string, number>, key: string): number | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

const isIdMap = (v: unknown): v is Record<string, number> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every(n => Number.isSafeInteger(n));

export function readMeta(meta: unknown): StartMeta | null {
  const m = objectOf(meta);
  if (!m || !Number.isSafeInteger(m.workspaceId) || !Number.isSafeInteger(m.boardId) || !Number.isSafeInteger(m.totalCards)) return null;
  if (!isIdMap(m.lanes) || !isIdMap(m.labels)) return null;
  return m as unknown as StartMeta;
}

/** The start record of ONE import of THIS user (the actor is IN the where: nobody reads another person's import). */
export const startRecord = (db: PrismaClient | Tx, userId: number, importId: string) =>
  db.auditEvent.findFirst({
    where: {actorUserId: userId, action: IMPORT_START, targetType: 'import', targetId: importId},
    orderBy: {id: 'asc'},
    select: {meta: true},
  });

class TooManyCards extends Error {}
class LaneFull extends Error {}
class UnknownLane extends Error {}
class ChunkLimited extends Error {}

/* ----------------------------------------------------------------- export */

type ExportCard = {
  id: number;
  number: number | null;
  title: string;
  description: string;
  priority: string;
  startDate: string | null;
  dueDate: string | null;
  completed: boolean;
  archived: boolean;
  createdAt: string;
  labels: string[];
  assignees: string[];
  checklists: {title: string; items: {text: string; done: boolean; assignee: string | null; dueDate: string | null}[]}[];
  comments: {author: string | null; createdAt: string; text: string}[];
  attachments: {name: string; url: string | null}[];
};

type ExportLane = {name: string; archived: boolean; wipLimit: number | null};
type ExportEvent =
  | {kind: 'lanes'; lanes: ExportLane[]}
  | ({kind: 'lane'} & ExportLane)
  | {kind: 'card'; lane: number; laneName: string; card: ExportCard}
  | {kind: 'lane_end'}
  | {kind: 'end'; truncated: boolean; cards: number; next: ExportCursor | null};

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

type ExportRow = {
  ord: number; id: number; number: number | null; lane_id: number; title: string; description_md: string; position: string; priority: string;
  start_date: Date | null; due_date: Date | null; completed_at: Date | null; archived_at: Date | null; created_at: Date;
};
/** Where the next batch starts: lane `lane` (an index into the lane list), after the card at (position, id), or at its start. */
export type ExportCursor = {lane: number; after: {position: string; id: number} | null};

/** The `?cursor=` text of a cursor: `<lane>` or `<lane>~<id>~<position>` (position keys are base-62, URL-safe). */
export const cursorText = (cur: ExportCursor): string => (cur.after ? `${cur.lane}~${cur.after.id}~${cur.after.position}` : String(cur.lane));
/** The cursor a `?cursor=` names (`start` = the first page), or null when it is not one this route made. */
export function parseCursor(raw: string): ExportCursor | null {
  if (raw === 'start') return {lane: 0, after: null};
  const m = /^(\d{1,3})(?:~(\d{1,10})~([0-9A-Za-z]{1,64}))?$/.exec(raw);
  if (!m) return null;
  const lane = Number(m[1]);
  if (m[2] === undefined) return {lane, after: null};
  const id = Number(m[2]);
  return id > 0 && id <= 2_147_483_647 ? {lane, after: {position: m[3]!, id}} : null;
}

/**
 * The next `take` cards of the board in export order (lane order, then position, id) from `cur`: ONE statement, a
 * UNION ALL of per-lane reads that each walk `cards (workspace_id, lane_id, position, id)` with a keyset, never a sort of
 * the whole board. Only as many lanes as their card counts say are needed to fill `take`: when the answer comes back
 * short, every lane in it is finished and the next batch starts at `nextLane`.
 */
function exportBatch(
  db: PrismaClient, workspaceId: number, boardId: number, lanes: {id: number}[], counts: Map<number, number>, readIn: Map<number, number>,
  cur: ExportCursor, take: number
): Promise<{rows: ExportRow[]; nextLane: number}> {
  const branches: Prisma.Sql[] = [];
  let planned = 0;
  let i = cur.lane;
  for (; i < lanes.length && (branches.length === 0 || planned < take); i++) {
    const lane = lanes[i]!;
    const after = i === cur.lane ? cur.after : null;
    planned += Math.max(0, (counts.get(lane.id) ?? 0) - (after ? (readIn.get(lane.id) ?? 0) : 0));
    branches.push(Prisma.sql`(SELECT ${i}::int AS ord, c.id, c.number, c.lane_id, c.title, c.description_md, c.position, c.priority,
             c.start_date, c.due_date, c.completed_at, c.archived_at, c.created_at
      FROM cards c
      WHERE c.workspace_id = ${workspaceId}::int AND c.lane_id = ${lane.id}::int AND c.board_id = ${boardId}::int
        ${after ? Prisma.sql`AND (c.position, c.id) > (${after.position}::text COLLATE "C", ${after.id}::int)` : Prisma.empty}
      ORDER BY c.position, c.id
      LIMIT ${take}::int)`);
  }
  const nextLane = i;
  return db
    .$queryRaw<ExportRow[]>`
      SELECT ord, id, number, lane_id, title, description_md, position, priority, start_date, due_date, completed_at, archived_at, created_at
      FROM (${Prisma.join(branches, ' UNION ALL ')}) t
      ORDER BY ord, position COLLATE "C", id
      LIMIT ${take}::int`
    .then(rows => ({rows, nextLane}));
}

/** Labels, people, checklists, comments, attachments and every name they need for one batch: ONE round trip (6 reads side by side). */
async function exportChildren(db: PrismaClient, workspaceId: number, ids: number[]) {
  const list = Prisma.join(ids);
  const [cardLabels, cardMembers, checklists, comments, attachments, users] = await Promise.all([
    db.cardLabel.findMany({where: {cardId: {in: ids}}, select: {cardId: true, labelId: true}, take: ids.length * 50}),
    db.cardMember.findMany({where: {workspaceId, cardId: {in: ids}}, select: {cardId: true, userId: true}, take: ids.length * 50}),
    db.checklist.findMany({
      where: {workspaceId, cardId: {in: ids}},
      orderBy: [{position: 'asc'}, {id: 'asc'}],
      take: ids.length * 20,
      select: {cardId: true, title: true, items: {orderBy: [{position: 'asc'}, {id: 'asc'}], take: 100, select: {text: true, doneAt: true, assigneeId: true, dueDate: true}}},
    }),
    db.$queryRaw<{card_id: number; author_id: number | null; body_md: string; created_at: Date}[]>`
      SELECT card_id, author_id, body_md, created_at FROM (
        SELECT card_id, author_id, body_md, created_at, id,
               row_number() OVER (PARTITION BY card_id ORDER BY id) AS rn
        FROM comments
        WHERE workspace_id = ${workspaceId} AND card_id IN (${list})
      ) t WHERE rn <= ${EXPORT_COMMENTS_PER_CARD} ORDER BY card_id, id`,
    db.attachment.findMany({
      where: {workspaceId, cardId: {in: ids}, ready: true},
      orderBy: {id: 'asc'},
      take: ids.length * 50,
      select: {cardId: true, name: true, url: true},
    }),
    // Names only, never an email: every person the batch's assignees, comments and checklist items name (a superset
    // of what is shown, read beside them instead of after them; only looked up by id).
    db.$queryRaw<{id: number; name: string}[]>`
      SELECT u.id, u.name FROM users u
      WHERE u.id IN (
        SELECT user_id FROM card_members WHERE workspace_id = ${workspaceId} AND card_id IN (${list})
        UNION SELECT author_id FROM comments WHERE workspace_id = ${workspaceId} AND card_id IN (${list}) AND author_id IS NOT NULL
        UNION SELECT ci.assignee_id FROM checklist_items ci JOIN checklists cl ON cl.id = ci.checklist_id
              WHERE cl.workspace_id = ${workspaceId} AND cl.card_id IN (${list}) AND ci.assignee_id IS NOT NULL
      )
      LIMIT ${ids.length * 300}::int`,
  ]);
  const names = new Map<number, string>(users.map(u => [u.id, u.name]));
  return {cardLabels, cardMembers, checklists, comments, attachments, names};
}

/**
 * Cards in keyset batches of `EXPORT_BATCH` over the WHOLE board (lane, position, id): empty lanes cost no extra
 * query; a batch's children and names in ONE round trip, side by side with the read of the NEXT batch's cards, so
 * the export costs about one round trip per batch.
 */
async function* exportEvents(
  db: PrismaClient, workspaceId: number, boardId: number, labelNames: Map<number, string>,
  start: ExportCursor = {lane: 0, after: null}, cap: number = EXPORT_CARD_CAP
): AsyncGenerator<ExportEvent> {
  const [lanes, counts] = await Promise.all([
    db.lane.findMany({
      where: {workspaceId, boardId},
      orderBy: [{position: 'asc'}, {id: 'asc'}],
      take: 200,
      select: {id: true, name: true, archivedAt: true, wipLimit: true},
    }),
    // How many cards each lane holds (archived ones too: the export has them): only steers how many lanes one batch reads.
    db.$queryRaw<{lane_id: number; n: number}[]>`
      SELECT lane_id, count(*)::int AS n FROM cards WHERE workspace_id = ${workspaceId} AND board_id = ${boardId} GROUP BY lane_id LIMIT 1000`,
  ]);
  const countOf = new Map(counts.map(r => [r.lane_id, r.n]));
  const readIn = new Map<number, number>();
  yield {kind: 'lanes', lanes: lanes.map(l => ({name: l.name, archived: l.archivedAt !== null, wipLimit: l.wipLimit}))};
  let total = 0;
  let truncated = false;
  let stopAt: ExportCursor | null = null;
  let laneAt = -1;
  const openLane = function* (upTo: number): Generator<ExportEvent> {
    while (laneAt < upTo) {
      if (laneAt >= 0) yield {kind: 'lane_end'};
      laneAt++;
      const l = lanes[laneAt]!;
      yield {kind: 'lane', name: l.name, archived: l.archivedAt !== null, wipLimit: l.wipLimit};
    }
  };
  const laneIndex = new Map(lanes.map((l, i) => [l.id, i]));
  const batch = (cur: ExportCursor, take: number) => {
    const p = exportBatch(db, workspaceId, boardId, lanes, countOf, readIn, cur, take);
    p.catch(() => undefined); // awaited below; never an unhandled rejection if the download is cancelled first
    return p;
  };
  let take = Math.min(EXPORT_BATCH, cap);
  let pending = start.lane < lanes.length ? batch(start, take) : null;
  while (pending) {
    const {rows, nextLane} = await pending;
    pending = null;
    total += rows.length;
    // Where the next batch starts: after the last card of a full batch, else at the first lane this one did not read.
    const last = rows[rows.length - 1];
    const next: ExportCursor | null =
      rows.length === take && last ? {lane: last.ord, after: {position: last.position, id: last.id}} : nextLane < lanes.length ? {lane: nextLane, after: null} : null;
    const nextTake = Math.min(EXPORT_BATCH, cap - total);
    for (const r of rows) readIn.set(r.lane_id, (readIn.get(r.lane_id) ?? 0) + 1);
    if (next && nextTake <= 0) {
      truncated = true;
      stopAt = next;
    }
    else if (next) pending = batch(next, nextTake);
    take = nextTake;
    if (!rows.length) continue;
    const cards = rows.map(r => ({
      id: r.id, number: r.number, laneId: r.lane_id, title: r.title, descriptionMd: r.description_md, position: r.position, priority: r.priority,
      startDate: r.start_date, dueDate: r.due_date, completedAt: r.completed_at, archivedAt: r.archived_at, createdAt: r.created_at,
    }));
    const {cardLabels, cardMembers, checklists, comments, attachments, names} = await exportChildren(db, workspaceId, cards.map(c => c.id));
    const group = <T extends {cardId: number}>(rows: T[]) => {
      const m = new Map<number, T[]>();
      for (const r of rows) (m.get(r.cardId) ?? m.set(r.cardId, []).get(r.cardId)!).push(r);
      return m;
    };
    const labelsBy = group(cardLabels);
    const membersBy = group(cardMembers);
    const checklistsBy = group(checklists);
    const attachmentsBy = group(attachments.flatMap(a => (a.cardId === null ? [] : [{...a, cardId: a.cardId}])));
    const commentsBy = group(comments.map(c => ({...c, cardId: c.card_id})));
    for (const card of cards) {
      const li = laneIndex.get(card.laneId) ?? laneAt;
      yield* openLane(li);
      yield {
        kind: 'card',
        lane: li,
        laneName: lanes[li]!.name,
        card: {
          id: card.id,
          number: card.number,
          title: card.title,
          description: card.descriptionMd,
          priority: card.priority,
          startDate: day(card.startDate),
          dueDate: day(card.dueDate),
          completed: card.completedAt !== null,
          archived: card.archivedAt !== null,
          createdAt: card.createdAt.toISOString(),
          labels: (labelsBy.get(card.id) ?? []).flatMap(l => (labelNames.has(l.labelId) ? [labelNames.get(l.labelId)!] : [])),
          assignees: (membersBy.get(card.id) ?? []).flatMap(m => (names.has(m.userId) ? [names.get(m.userId)!] : [])),
          checklists: (checklistsBy.get(card.id) ?? []).map(cl => ({title: cl.title, items: cl.items.map(i => ({text: i.text, done: i.doneAt !== null, assignee: i.assigneeId === null ? null : (names.get(i.assigneeId) ?? null), dueDate: day(i.dueDate)}))})),
          comments: (commentsBy.get(card.id) ?? []).map(c => ({
            author: c.author_id === null ? null : (names.get(c.author_id) ?? null),
            createdAt: c.created_at.toISOString(),
            text: c.body_md,
          })),
          // Uploaded files are private: only their name is exported, never a link to the bytes.
          attachments: (attachmentsBy.get(card.id) ?? []).map(a => ({name: a.name, url: a.url})),
        },
      };
    }
  }
  // Remaining (empty) lanes, then close the last open one.
  yield* openLane(lanes.length - 1);
  if (laneAt >= 0) yield {kind: 'lane_end'};
  yield {kind: 'end', truncated, cards: total, next: stopAt};
}

async function* jsonParts(head: Record<string, unknown>, events: AsyncGenerator<ExportEvent>): AsyncGenerator<string> {
  const lead = JSON.stringify(head);
  yield `${lead.slice(0, -1)},"lanes":[`;
  let lanes = 0;
  let cards = 0;
  for await (const e of events) {
    if (e.kind === 'lanes') continue;
    if (e.kind === 'lane') {
      yield `${lanes++ ? ',' : ''}{"name":${JSON.stringify(e.name)},"archived":${e.archived},"wipLimit":${e.wipLimit ?? 'null'},"cards":[`;
      cards = 0;
    } else if (e.kind === 'card') {
      yield `${cards++ ? ',' : ''}${JSON.stringify(e.card)}`;
    } else if (e.kind === 'lane_end') yield ']}';
    else yield `],"truncated":${e.truncated},"cardCount":${e.cards}}`;
  }
}

async function* csvParts(events: AsyncGenerator<ExportEvent>, header = true): AsyncGenerator<string> {
  if (header) yield `﻿${csvRow(CSV_COLUMNS)}`;
  for await (const e of events) {
    if (e.kind !== 'card') continue;
    const c = e.card;
    const total = c.checklists.reduce((n, cl) => n + cl.items.length, 0);
    const done = c.checklists.reduce((n, cl) => n + cl.items.filter(i => i.done).length, 0);
    yield csvRow([
      e.laneName,
      c.id,
      c.title,
      c.description,
      c.labels.join('; '),
      c.priority,
      c.assignees.join('; '),
      c.startDate,
      c.dueDate,
      c.completed ? 'yes' : 'no',
      c.archived ? 'yes' : 'no',
      done,
      total,
      c.comments.length,
      c.attachments.map(a => a.url ?? a.name).join('; '),
      c.createdAt,
      c.number ?? '',
    ]);
  }
}

function streamOf(parts: AsyncGenerator<string>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await parts.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(next.value));
      } catch (err) {
        console.error(`export stream: ${(err as Error).message}`);
        controller.error(err);
      }
    },
    async cancel() {
      await parts.return(undefined);
    },
  });
}

/** Board admin (or workspace admin) only; the refusal is the answer to send. */
async function exportAccess(db: PrismaClient, userId: number, boardId: number | undefined) {
  if (!boardId) return {status: 404 as const, body: problem('not_found', 'No such board.')};
  const access = await boardAccess(db, boardId, userId);
  if (!access) return {status: 404 as const, body: problem('not_found', 'No such board.')};
  if (!access.canAdmin) return {status: 403 as const, body: problem('forbidden', 'You do not have access to this.')};
  return {boardId, access};
}

/**
 * ONE page of an export (`?cursor=`), at most EXPORT_PAGE_CARDS cards, built whole (it is bounded) so the next cursor can
 * travel with it. The browser assembles the file (SPEC §5b: "paged GET routes assembled in the browser"):
 *   - json: `{format: 'lanefold.board.page.v1', exportedAt, board, labels, lanes: [{name, archived, wipLimit}],
 *            cards: [{lane: <index into lanes>, ...card}], next: <cursor> | null}`; the file is the head with each lane's
 *            cards in page order, like the one-answer export.
 *   - csv:  the rows (the BOM and header on the first page only), next cursor in the `x-export-next` header (absent at
 *           the end); the pages joined in order are the file.
 */
async function exportPage(
  format: 'json' | 'csv',
  file: string,
  head: {board: {name: string; visibility: string; archived: boolean}; labels: {name: string; color: string}[]},
  events: AsyncGenerator<ExportEvent>,
  firstPage: boolean
): Promise<Response> {
  let lanes: ExportLane[] = [];
  const cards: string[] = [];
  const rows: string[] = [];
  let next: ExportCursor | null = null;
  const tee = async function* (): AsyncGenerator<ExportEvent> {
    for await (const e of events) {
      if (e.kind === 'lanes') lanes = e.lanes;
      else if (e.kind === 'card' && format === 'json') cards.push(JSON.stringify({lane: e.lane, ...e.card}));
      else if (e.kind === 'end') next = e.next;
      yield e;
    }
  };
  if (format === 'csv') for await (const part of csvParts(tee(), firstPage)) rows.push(part);
  else for await (const _ of tee()) void _;
  const nextText = next ? cursorText(next) : null;
  const headers: Record<string, string> = {
    'content-type': format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="${file}"`,
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  };
  if (nextText) headers['x-export-next'] = nextText;
  if (format === 'csv') return new Response(rows.join(''), {status: 200, headers});
  const lead = JSON.stringify({format: 'lanefold.board.page.v1', exportedAt: new Date().toISOString(), ...head, lanes});
  return new Response(`${lead.slice(0, -1)},"cards":[${cards.join(',')}],"next":${JSON.stringify(nextText)}}`, {status: 200, headers});
}

async function exportResponse(c: Context<{Variables: {db: PrismaClient; viewer: Viewer}}, any, any>, format: 'json' | 'csv') {
  const db = c.var.db;
  const userId = c.var.viewer.id!;
  const ctx = await exportAccess(db, userId, idOf(c.req.param('id')));
  if ('status' in ctx) return c.json(ctx.body, ctx.status);
  const {workspaceId} = ctx.access;
  // `?cursor=`: ONE page for the browser to assemble (DATA-6). `start` is the first page; the rest are the `next` the
  // previous page answered. Only the first page counts as an export (audit row, EXPORTS_PER_HOUR); every page counts
  // against a per-person hourly page budget, so a script replaying cursors stays bounded.
  const rawCursor = c.req.query('cursor');
  const cursor = rawCursor === undefined ? null : parseCursor(rawCursor);
  if (rawCursor !== undefined && !cursor) return invalid(c, {cursor: {code: 'invalid', message: 'Start the export again.'}});
  if (cursor && (await softLimited(userId, 'export-pages', EXPORT_PAGES_PER_HOUR, 3600))) {
    c.header('Retry-After', '600');
    return c.json(problem('export_rate_limited', 'You exported many boards in the last hour. Try again later.'), 429);
  }
  const first = rawCursor === undefined || rawCursor === 'start';
  // A person may export so many times an hour (each one reads the whole board). The labels are read beside it; the
  // board's name, visibility and archived flag came with the access check.
  const [recent, labels] = await Promise.all([
    db.auditEvent.findMany({
      where: {actorUserId: userId, action: 'board.exported', createdAt: {gt: new Date(Date.now() - 3_600_000)}},
      orderBy: {id: 'desc'},
      select: {id: true},
      take: EXPORTS_PER_HOUR,
    }),
    db.label.findMany({where: {workspaceId, boardId: ctx.boardId}, orderBy: {id: 'asc'}, take: 100, select: {id: true, name: true, colorHex: true}}),
  ]);
  if (first && recent.length >= EXPORTS_PER_HOUR) {
    c.header('Retry-After', '600');
    return c.json(problem('export_rate_limited', 'You exported many boards in the last hour. Try again later.'), 429);
  }
  const board = {name: ctx.access.name, visibility: ctx.access.visibility, archived: ctx.access.archived};
  if (first) await audit(db, {actorUserId: userId, action: 'board.exported', target: ['board', ctx.boardId], meta: {format, paged: cursor !== null}});
  const labelNames = new Map(labels.map(l => [l.id, l.name]));
  const file = `${safeFileBase(board.name)}-${new Date().toISOString().slice(0, 10)}.${format}`;
  if (cursor) return exportPage(format, file, {board, labels: labels.map(l => ({name: l.name, color: l.colorHex}))}, exportEvents(db, workspaceId, ctx.boardId, labelNames, cursor, EXPORT_PAGE_CARDS), rawCursor === 'start');
  const events = exportEvents(db, workspaceId, ctx.boardId, labelNames);
  const parts =
    format === 'json'
      ? jsonParts(
          {
            format: 'lanefold.board.v1',
            exportedAt: new Date().toISOString(),
            board: {name: board.name, visibility: board.visibility, archived: board.archived},
            labels: labels.map(l => ({name: l.name, color: l.colorHex})),
          },
          events
        )
      : csvParts(events);
  return new Response(streamOf(parts), {
    status: 200,
    headers: {
      'content-type': format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${file}"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

/* ----------------------------------------------------------------- routes */

export const importExportRoutes = new Hono()
  /* ------------------------------------------------------------ dry run */
  .post('/workspaces/:id/import/trello/dry-run', dryRunBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const workspaceId = idOf(c.req.param('id'));
    if (!workspaceId) return notFound(c);
    const member = await membership(db, workspaceId, userId);
    if (!member) return notFound(c);
    if (rankOf(member.role) < 2) return forbidden(c);
    const counts = c.req.valid('json') as DryRunCounts;
    const [ent, recent] = await Promise.all([getEntitlements(db, workspaceId), recentBoards(db, workspaceId, userId)]);
    // Nothing below writes: the answer is a list of reasons the real import would be refused.
    const problems: {code: string; limit?: number; value?: number}[] = [];
    if (ent?.readOnly) problems.push({code: 'read_only'});
    if (recent >= BOARDS_PER_HOUR) problems.push({code: 'board_rate_limited', limit: BOARDS_PER_HOUR});
    if (counts.cards + counts.lanes === 0) problems.push({code: 'empty'});
    if (counts.lanes > IMPORT_LIMITS.lanes) problems.push({code: 'too_many_lanes', limit: IMPORT_LIMITS.lanes, value: counts.lanes});
    if (counts.labels > IMPORT_LIMITS.labels) problems.push({code: 'too_many_labels', limit: IMPORT_LIMITS.labels, value: counts.labels});
    if (counts.cards > IMPORT_LIMITS.cards) problems.push({code: 'too_many_cards', limit: IMPORT_LIMITS.cards, value: counts.cards});
    if (counts.maxLaneCards > MAX_CARDS_PER_LANE) problems.push({code: 'lane_full', limit: MAX_CARDS_PER_LANE, value: counts.maxLaneCards});
    return c.json({
      canImport: problems.length === 0,
      problems,
      limits: {lanes: IMPORT_LIMITS.lanes, labels: IMPORT_LIMITS.labels, cards: IMPORT_LIMITS.cards, cardsPerLane: MAX_CARDS_PER_LANE, chunkCards: IMPORT_LIMITS.chunkCards},
      counts,
    });
  })

  /* -------------------------------------------------------------- start */
  .post('/workspaces/:id/import/trello/start', startBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const workspaceId = idOf(c.req.param('id'));
    if (!workspaceId) return notFound(c);
    const member = await membership(db, workspaceId, userId);
    if (!member) return notFound(c);
    if (rankOf(member.role) < 2) return forbidden(c);
    const body = c.req.valid('json') as StartBody;

    // A retry of a start that already worked answers the same board, without the checks that would now fail (rate, plan).
    const earlier = await startRecord(db, userId, body.importId);
    const resumed = earlier ? readMeta(earlier.meta) : null;
    if (earlier) {
      if (!resumed || resumed.workspaceId !== workspaceId || resumed.source !== undefined) return c.json(problem('import_id_used', 'That import key belongs to another import.'), 409);
      const access = await boardAccess(db, resumed.boardId, userId);
      if (!access || access.workspaceId !== workspaceId) return notFound(c, 'board');
      return c.json({board: {id: resumed.boardId}, lanes: resumed.lanes, labels: resumed.labels, resumed: true});
    }

    const ent = await getEntitlements(db, workspaceId);
    if (ent?.readOnly) return readOnly(c);
    if ((await recentBoards(db, workspaceId, userId)) >= BOARDS_PER_HOUR) {
      c.header('Retry-After', '600');
      return c.json(problem('board_rate_limited', 'You created many boards in the last hour. Try again later.'), 429);
    }

    const laneKeys = keysAtEnd(null, body.lanes.length);
    const out = await writeTx(db, async tx => {
      // Two parallel starts with one key queue here; the second finds the first one's record.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${userId}::int, hashtext(${body.importId}))`;
      const again = await startRecord(tx, userId, body.importId);
      const againMeta = again ? readMeta(again.meta) : null;
      if (againMeta) return {meta: againMeta, resumed: true};
      // The plan's open-board limit (Free: 10), decided under the workspace row lock.
      if (ent && (await boardLimitReached(tx, workspaceId, ent.limits.maxBoards))) return 'board_limit' as const;
      const board = await tx.board.create({
        data: {workspaceId, name: body.name, visibility: 'private', bgKind: 'color', rev: 1n, createdBy: userId},
        select: {id: true},
      });
      // The importer is a board admin, like the creator of any board.
      await tx.boardMember.create({data: {boardId: board.id, workspaceId, userId, role: 'admin'}});
      const lanes = body.lanes.length
        ? await tx.lane.createManyAndReturn({
            data: body.lanes.map((l, i) => ({boardId: board.id, workspaceId, name: l.name, position: laneKeys[i]!, updatedRev: 1n})),
            select: {id: true, position: true},
          })
        : [];
      const labels = body.labels.length
        ? await tx.label.createManyAndReturn({
            data: body.labels.map(l => ({boardId: board.id, workspaceId, name: l.name, colorHex: l.color})),
            select: {id: true, name: true},
          })
        : [];
      // Lanes are matched by their (unique) key; labels by id order, which is the order of `data` (one multi-row INSERT).
      const laneByKey = new Map(lanes.map(l => [l.position, l.id]));
      const laneMap: Record<string, number> = Object.create(null);
      body.lanes.forEach((l, i) => (laneMap[l.ext] = laneByKey.get(laneKeys[i]!)!));
      const labelIds = labels.map(l => l.id).sort((a, b) => a - b);
      const labelMap: Record<string, number> = Object.create(null);
      body.labels.forEach((l, i) => (labelMap[l.ext] = labelIds[i]!));
      const meta: StartMeta = {workspaceId, boardId: board.id, totalCards: body.totalCards, lanes: laneMap, labels: labelMap};
      await tx.auditEvent.create({
        data: {actorUserId: userId, action: IMPORT_START, targetType: 'import', targetId: body.importId, meta: meta as unknown as Prisma.InputJsonObject},
        select: {id: true},
      });
      await tx.activity.create({data: {workspaceId, boardId: board.id, actorId: userId, kind: 'board.created', meta: {name: body.name, imported: true}}});
      return {meta, resumed: false};
    });
    if (out === 'board_limit') return c.json(problem('board_limit_reached', boardLimitMessage(ent?.limits.maxBoards ?? 0)), 409);
    return c.json({board: {id: out.meta.boardId}, lanes: out.meta.lanes, labels: out.meta.labels, resumed: out.resumed}, out.resumed ? 200 : 201);
  })

  /* -------------------------------------------------------------- chunk */
  .post('/boards/:id/import/trello/cards', chunkBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const boardId = idOf(c.req.param('id'));
    if (!boardId) return notFound(c, 'board');
    const access = await boardAccess(db, boardId, userId);
    if (!access) return notFound(c, 'board');
    if (!access.canWrite) return forbidden(c);
    if (access.archived) return c.json(problem('board_archived', 'This board is archived.'), 409);
    // Each chunk can write a few thousand rows (cards, checklist items, comments): a per-user hourly cap (two full
    // 5,000-card imports' worth) keeps a script from filling the database (security.md A06). Only a chunk that
    // creates cards counts and is refused: a retried chunk already imported writes nothing (answered "skipped").
    const limit = await softCheck(userId, 'import-chunk', IMPORT_CHUNKS_PER_HOUR, 3600);
    const ent = await getEntitlements(db, access.workspaceId);
    if (ent?.readOnly) return readOnly(c);
    const {workspaceId} = access;
    const body = c.req.valid('json') as ChunkBody;
    // The import must be this person's, for THIS board (a key of another board or person is "not found").
    const record = await startRecord(db, userId, body.importId);
    const meta = record ? readMeta(record.meta) : null;
    // A CSV or Jira import (card-import.ts) has its own chunk route and card shape.
    if (!meta || meta.boardId !== boardId || meta.workspaceId !== workspaceId || meta.source !== undefined) return notFound(c, 'import');

    let result: {created: number; skipped: number; rev: bigint};
    try {
      result = await writeTx(db, async tx => {
        const exts = body.cards.map(card => card.ext);
        const known = await tx.card.findMany({where: {boardId, importId: body.importId, externalId: {in: exts}}, select: {externalId: true}, take: exts.length});
        const have = new Set(known.map(k => k.externalId));
        const fresh = body.cards.filter(card => !have.has(card.ext));
        if (!fresh.length) return {created: 0, skipped: body.cards.length, rev: access.rev};
        if (limit.limited) throw new ChunkLimited();
        const already = await tx.card.count({where: {boardId, importId: body.importId}});
        if (already + fresh.length > meta.totalCards) throw new TooManyCards();
        if (fresh.some(card => own(meta.lanes, card.lane) === undefined)) throw new UnknownLane();

        const rev = await bumpRev(tx, boardId, workspaceId);
        // The last key of every lane this chunk touches: ONE statement.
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
        // One block of numbers for the chunk; a twin chunk's skipped rows leave harmless gaps.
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
            dueDate: card.due ? new Date(`${card.due}T00:00:00.000Z`) : null,
            completedAt: card.done ? now : null,
            checklistTotal: card.checklists.reduce((n, cl) => n + cl.items.length, 0),
            checklistDone: card.checklists.reduce((n, cl) => n + cl.items.filter(i => i.done).length, 0),
            commentCount: card.comments.length,
            attachmentCount: card.links.length,
            updatedRev: rev,
            importId: body.importId,
            externalId: card.ext,
            createdBy: userId,
          })),
          // A racing twin of this chunk inserts the same keys: the unique index skips them instead of failing.
          skipDuplicates: true,
          select: {id: true, externalId: true, laneId: true},
        });
        const byExt = new Map(fresh.map(card => [card.ext, card]));
        const made = created.flatMap(row => {
          const card = byExt.get(row.externalId ?? '');
          return card ? [{id: row.id, laneId: row.laneId, card}] : [];
        });

        // Per-lane counts, one statement; a lane that would pass the safety cap rolls the whole chunk back.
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

        const checklistRows = made.flatMap(m => {
          const keys = keysAtEnd(null, m.card.checklists.length);
          return m.card.checklists.map((cl, i) => ({cardId: m.id, workspaceId, title: cl.name, position: keys[i]!, source: cl}));
        });
        if (checklistRows.length) {
          const rows = await tx.checklist.createManyAndReturn({
            data: checklistRows.map(({source: _s, ...row}) => row),
            select: {id: true, cardId: true, position: true},
          });
          const idOfList = new Map(rows.map(r => [`${r.cardId}:${r.position}`, r.id]));
          const items = checklistRows.flatMap(row => {
            const checklistId = idOfList.get(`${row.cardId}:${row.position}`);
            if (checklistId === undefined) return [];
            const keys = keysAtEnd(null, row.source.items.length);
            return row.source.items.map((it, i) => ({checklistId, workspaceId, text: it.text, position: keys[i]!, doneAt: it.done ? now : null}));
          });
          if (items.length) await tx.checklistItem.createMany({data: items});
        }

        const comments = made.flatMap(m =>
          m.card.comments.map(cm => ({
            cardId: m.id,
            workspaceId,
            // The importer owns the row; the text says who wrote it in Trello. Nobody is impersonated.
            authorId: userId,
            bodyMd: `Imported comment by ${cm.by}${cm.at ? ` on ${cm.at.slice(0, 10)}` : ''}:\n\n${cm.text}`.slice(0, 5000),
            // Never in the future: a future date would count against the importer's comment rate limit until it passed.
            ...(cm.at ? {createdAt: new Date(Math.min(Date.parse(cm.at), now.getTime()))} : {}),
          }))
        );
        if (comments.length) await tx.comment.createMany({data: comments});

        const links = made.flatMap(m => m.card.links.map(l => ({workspaceId, cardId: m.id, url: l.url, name: l.name, ready: true, uploadedBy: userId})));
        if (links.length) await tx.attachment.createMany({data: links});

        await tx.activity.createMany({
          data: made.map(m => ({workspaceId, boardId, cardId: m.id, actorId: userId, kind: 'card.created', meta: {title: m.card.title, imported: true}})),
        });
        return {created: made.length, skipped: body.cards.length - made.length, rev};
      });
    } catch (err) {
      if (err instanceof ChunkLimited) return c.json(problem('rate_limited', 'You imported a lot in the last hour. Try again later.'), 429);
      if (err instanceof TooManyCards) return c.json(problem('import_too_large', 'This import holds more cards than it announced.'), 409);
      if (err instanceof LaneFull) return c.json(problem('lane_card_limit', `A list holds up to ${MAX_CARDS_PER_LANE} cards.`), 409);
      if (err instanceof UnknownLane) return invalid(c, {cards: {code: 'invalid', message: 'A card names a list that is not in this import.'}});
      throw err;
    }
    if (result.created > 0) await limit.record();
    return c.json({created: result.created, skipped: result.skipped, rev: String(result.rev)});
  })

  /* ------------------------------------------------------------- export */
  .get('/boards/:id/export.json', withViewer, requireAuth, withDb, noStore, c => exportResponse(c, 'json'))
  .get('/boards/:id/export.csv', withViewer, requireAuth, withDb, noStore, c => exportResponse(c, 'csv'));
