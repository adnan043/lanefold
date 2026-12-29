import {describe, expect, it} from 'vitest';

import type {PrismaClient} from '../src/generated/prisma/client';
import {accessSelect, boardReadable, resolveAccess, workspaceReadOnly, type AccessRow} from '../src/server/board-access-via';
import {boardAccess} from '../src/server/workspaces';

/**
 * board-access-via.ts re-reads board access in the same query as a card or lane: its resolution must be EXACTLY
 * boardAccess()'s. Both run here on the same rows, over every role, seat, visibility and Inbox combination.
 */

const ME = 7;
const OTHER = 8;

function row(over: Partial<AccessRow> & {wsRole?: string | null; seat?: string | null}): AccessRow {
  const {wsRole = 'member', seat = null, ...rest} = over;
  return {
    workspaceId: 3,
    visibility: 'workspace',
    inboxOf: null,
    archivedAt: null,
    rev: 12n,
    name: 'Roadmap',
    bgKind: 'color',
    bgColor1: '#112233',
    bgColor2: '#445566',
    bgAngle: 135,
    bgPattern: 'none',
    bgFileId: null,
    cardNumbers: false,
    cardAging: false,
    voting: false,
    memberInvites: 'admins',
    selfJoin: false,
    boardMembers: seat ? [{role: seat}] : [],
    workspace: {graceUntil: null, members: wsRole ? [{role: wsRole}] : []},
    ...rest,
  };
}

/** A client whose board.findFirst answers `r` (boardAccess() reads exactly one board row). */
const fakeDb = (r: AccessRow | null) => ({board: {findFirst: async () => r}}) as unknown as PrismaClient;

describe('resolveAccess matches boardAccess', () => {
  const wsRoles = [null, 'viewer', 'member', 'admin', 'owner', 'bogus'];
  const seats = [null, 'viewer', 'member', 'admin', 'bogus'];
  const visibilities = ['private', 'workspace', 'public'];
  const inboxes = [null, ME, OTHER];
  const cases: AccessRow[] = [];
  for (const wsRole of wsRoles)
    for (const seat of seats)
      for (const visibility of visibilities)
        for (const inboxOf of inboxes)
          for (const archivedAt of [null, new Date(0)]) cases.push(row({wsRole, seat, visibility, inboxOf, archivedAt}));

  it(`gives the same answer on all ${cases.length} combinations`, async () => {
    for (const r of cases) {
      const expected = await boardAccess(fakeDb(r), 1, ME);
      expect(resolveAccess(r, ME), JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).toEqual(expected);
    }
  });

  it('selects every column boardAccess() resolves from, plus the grace clock', () => {
    const select = accessSelect(ME);
    for (const key of Object.keys(row({}))) expect(select).toHaveProperty(key);
    expect(select.workspace.select).toHaveProperty('graceUntil', true);
    expect(select.boardMembers.where).toEqual({userId: ME});
    expect(select.workspace.select.members.where).toEqual({userId: ME});
  });
});

/**
 * A tiny evaluator for the Prisma `where` shapes boardReadable() uses (AND, OR, relation `some`, `not`, `in`, equality),
 * on a board row with its relations as arrays: enough to check the filter against resolveAccess without a database.
 */
function matches(where: Record<string, unknown>, rowValue: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Record<string, unknown>[]).every(w => matches(w, rowValue));
    if (key === 'OR') return (cond as Record<string, unknown>[]).some(w => matches(w, rowValue));
    const value = rowValue[key];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ('some' in c) return (value as Record<string, unknown>[]).some(v => matches(c.some as Record<string, unknown>, v));
      if ('not' in c) return value !== c.not;
      if ('in' in c) return (c.in as unknown[]).includes(value);
      return matches(c, value as Record<string, unknown>);
    }
    return value === cond;
  });
}

describe('boardReadable (the export filter) matches resolveAccess', () => {
  // Roles outside these sets cannot be stored (CHECK constraints on workspace_members.role and board_members.role).
  const wsRoles = [null, 'viewer', 'member', 'admin', 'owner'];
  const seats = [null, 'viewer', 'member', 'admin'];
  const cases: {wsRole: string | null; seat: string | null; visibility: string; inboxOf: number | null}[] = [];
  for (const wsRole of wsRoles)
    for (const seat of seats)
      for (const visibility of ['private', 'workspace', 'public'])
        for (const inboxOf of [null, ME, OTHER]) cases.push({wsRole, seat, visibility, inboxOf});

  it(`gives the same answer on all ${cases.length} combinations, and never on an archived workspace`, () => {
    for (const k of cases) {
      const expected = resolveAccess(row(k), ME) !== null;
      for (const archivedAt of [null, new Date(0)]) {
        const board = {
          inboxOf: k.inboxOf,
          visibility: k.visibility,
          boardMembers: k.seat ? [{userId: ME, role: k.seat}, {userId: OTHER, role: 'admin'}] : [{userId: OTHER, role: 'admin'}],
          workspace: {archivedAt, members: [{userId: OTHER, role: 'owner'}, ...(k.wsRole ? [{userId: ME, role: k.wsRole}] : [])]},
        };
        expect(matches(boardReadable(ME), board), JSON.stringify({...k, archivedAt})).toBe(archivedAt === null && expected);
      }
    }
  });
});

describe('workspaceReadOnly', () => {
  it('skips the entitlements read while a grace clock is still running', async () => {
    const db = {$queryRaw: () => Promise.reject(new Error('must not read'))} as unknown as PrismaClient;
    expect(await workspaceReadOnly(db, 3, new Date(Date.now() + 60_000))).toBe(false);
  });
});
