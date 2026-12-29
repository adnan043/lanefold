import {afterAll, beforeAll, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {accessSelect, boardReadable, resolveAccess} from '../../src/server/board-access-via';
import {readableBoardSql} from '../../src/server/card-links';
import {boardReachable} from '../../src/server/workspaces';
import {configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

/**
 * card-links.ts `readableBoardSql` hides, per row, what a board does not let the reader open (linked cards, mirror
 * sources, "Mirrored on"). It must give EXACTLY the answer of `resolveAccess` (boardAccess) and `boardReadable`: all
 * three run here on the same rows in real Postgres, over every workspace role (owner / admin / member / viewer / a
 * guest with none), seat, visibility, Inbox (none, the reader's own, someone else's) and archived workspace.
 */
describe.skipIf(!DATABASE_URL)('readableBoardSql matches resolveAccess and boardReadable (integration, real Postgres)', () => {
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());

  it('gives the same answer on every combination', async () => {
    await resetDatabase();
    await signedIn(app, 'una@example.test', undefined, '203.0.113.91');
    await signedIn(app, 'oto@example.test', undefined, '203.0.113.92');
    const me = (await db.user.findUniqueOrThrow({where: {email: 'una@example.test'}, select: {id: true}})).id;
    const other = (await db.user.findUniqueOrThrow({where: {email: 'oto@example.test'}, select: {id: true}})).id;

    type Case = {wsRole: string | null; seat: string | null; visibility: string; inbox: 'none' | 'mine' | 'other'; archived: boolean};
    const cases: Case[] = [];
    for (const wsRole of ['owner', 'admin', 'member', 'viewer', null])
      for (const seat of [null, 'viewer', 'member', 'admin'])
        for (const visibility of ['private', 'workspace', 'public'])
          for (const inbox of ['none', 'mine', 'other'] as const)
            for (const archived of [false, true]) cases.push({wsRole, seat, visibility, inbox, archived});

    // One workspace and one board per case (an Inbox is one per person and workspace).
    const workspaces = await db.workspace.createManyAndReturn({
      data: cases.map((k, i) => ({name: `W${i}`, slug: `rbs-${i}`, archivedAt: k.archived ? new Date() : null})),
      select: {id: true},
    });
    await db.workspaceMember.createMany({
      data: cases.flatMap((k, i) => [
        {workspaceId: workspaces[i]!.id, userId: other, role: 'member'},
        ...(k.wsRole ? [{workspaceId: workspaces[i]!.id, userId: me, role: k.wsRole}] : []),
      ]),
    });
    const boards = await db.board.createManyAndReturn({
      data: cases.map((k, i) => ({
        workspaceId: workspaces[i]!.id,
        name: `B${i}`,
        visibility: k.visibility,
        inboxOf: k.inbox === 'mine' ? me : k.inbox === 'other' ? other : null,
      })),
      select: {id: true},
    });
    await db.boardMember.createMany({
      data: cases.flatMap((k, i) => (k.seat ? [{boardId: boards[i]!.id, workspaceId: workspaces[i]!.id, userId: me, role: k.seat}] : [])),
    });
    const ids = boards.map(b => b.id);

    const [bySql, byAccess, byReadable] = await Promise.all([
      db.$queryRaw<{id: number}[]>`SELECT sb.id FROM boards sb WHERE sb.id = ANY(${ids}::int[]) AND ${readableBoardSql(me)}`,
      db.board.findMany({where: {id: {in: ids}, ...boardReachable(me)}, select: {id: true, ...accessSelect(me)}}),
      db.board.findMany({where: {id: {in: ids}, ...boardReadable(me)}, select: {id: true}}),
    ]);
    const sql = new Set(bySql.map(r => r.id));
    const access = new Set(byAccess.filter(r => resolveAccess(r, me) !== null).map(r => r.id));
    const readable = new Set(byReadable.map(r => r.id));

    // Some open, some refused: the matrix is not vacuous.
    expect(access.size).toBeGreaterThan(0);
    expect(access.size).toBeLessThan(cases.length);
    cases.forEach((k, i) => {
      const id = ids[i]!;
      const label = JSON.stringify(k);
      expect(sql.has(id), `readableBoardSql vs resolveAccess: ${label}`).toBe(access.has(id));
      expect(readable.has(id), `boardReadable vs resolveAccess: ${label}`).toBe(access.has(id));
    });
  });
});
