import type {Context} from 'hono';

import type {Prisma, PrismaClient} from '../generated/prisma/client';
import type {ImpLabel, ImpLane} from '../lib/trello-import';
import {problem} from '../platform/guards';
import {boardLimitMessage} from './entitlements';
import {keysAtEnd} from './position-keys';
import {objectOf} from './validation';

/**
 * What every import's start shares (Trello: routes/import-export.ts; CSV and Jira: routes/card-import.ts): the start
 * record in `audit_events`, the new private board with its lists and labels, and the refusals decided inside the
 * transaction. A refusal is THROWN, so everything the transaction did rolls back (docs/product/ARCHITECTURE.md §3).
 */

type Tx = Prisma.TransactionClient;

export const IMPORT_START = 'board.import_started';

/* ---------------------------------------------------------- import record */

/** `newBoard`: the import made its own (private) board, so its people were matched among the whole workspace. */
export type StartMeta = {source?: string; newBoard?: boolean; workspaceId: number; boardId: number; totalCards: number; lanes: Record<string, number>; labels: Record<string, number>};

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

/* -------------------------------------------------------------- refusals */

export type StartReason = 'rate' | 'board_limit' | 'lane_limit' | 'label_limit';

export class StartRefused extends Error {
  constructor(readonly reason: StartReason) {
    super(reason);
  }
}

export function startRefusal(c: Context, reason: StartReason, maxBoards: number, limits: {lanes: number; labels: number} = {lanes: 50, labels: 50}) {
  if (reason === 'rate') {
    c.header('Retry-After', '600');
    return c.json(problem('board_rate_limited', 'You created many boards in the last hour. Try again later.'), 429);
  }
  if (reason === 'board_limit') return c.json(problem('board_limit_reached', boardLimitMessage(maxBoards)), 409);
  if (reason === 'lane_limit') return c.json(problem('limit_reached', `A board holds up to ${limits.lanes} lists.`), 409);
  return c.json(problem('limit_reached', `A board holds up to ${limits.labels} labels.`), 409);
}

/* ------------------------------------------------------------- new board */

export type ImportMaps = {boardId: number; lanes: Record<string, number>; labels: Record<string, number>};

/** A new private board with the import's lists and labels: the importer is its admin, `seats` its other people. */
export async function createImportBoard(
  tx: Tx,
  a: {workspaceId: number; userId: number; name: string; lanes: ImpLane[]; labels: ImpLabel[]; seats?: {userId: number; role: string}[]}
): Promise<ImportMaps> {
  const {workspaceId, userId} = a;
  const {id: boardId} = await tx.board.create({
    data: {workspaceId, name: a.name, visibility: 'private', bgKind: 'color', rev: 1n, createdBy: userId},
    select: {id: true},
  });
  await tx.boardMember.createMany({
    data: [{userId, role: 'admin'}, ...(a.seats ?? [])].map(s => ({boardId, workspaceId, userId: s.userId, role: s.role})),
    skipDuplicates: true,
  });
  const laneKeys = keysAtEnd(null, a.lanes.length);
  const lanes = a.lanes.length
    ? await tx.lane.createManyAndReturn({
        data: a.lanes.map((l, i) => ({boardId, workspaceId, name: l.name, position: laneKeys[i]!, updatedRev: 1n})),
        select: {id: true, position: true},
      })
    : [];
  const labels = a.labels.length
    ? await tx.label.createManyAndReturn({data: a.labels.map(l => ({boardId, workspaceId, name: l.name, colorHex: l.color})), select: {id: true}})
    : [];
  // Lists are matched by their (unique) key; labels by id order, which is the order of `data` (one multi-row INSERT).
  const laneByKey = new Map(lanes.map(l => [l.position, l.id]));
  const laneMap: Record<string, number> = Object.create(null);
  a.lanes.forEach((l, i) => (laneMap[l.ext] = laneByKey.get(laneKeys[i]!)!));
  const labelIds = labels.map(l => l.id).sort((x, y) => x - y);
  const labelMap: Record<string, number> = Object.create(null);
  a.labels.forEach((l, i) => (labelMap[l.ext] = labelIds[i]!));
  return {boardId, lanes: laneMap, labels: labelMap};
}
