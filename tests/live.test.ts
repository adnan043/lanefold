import {describe, expect, it} from 'vitest';

import {adminChatChannel, boardChannel, LIVE_EVENTS, userChannel, workspaceChatChannel, workspaceGrant} from '../src/lib/live-channels';
import {batches, MAX_DELIVERIES, plan} from '../src/server/live';

/** PERF-1: who hears about a change (src/server/live.ts), by boardAccess()'s rules, and how it is cut into calls. */

type Scope = Parameters<typeof plan>[0];
const scope = (s: Partial<{boards: [number, number][]; conversations: [number, number, number | null][]; users: number[]}>): Scope => ({
  boards: new Map(s.boards ?? []),
  conversations: new Map((s.conversations ?? []).map(([id, workspaceId, senderId]) => [id, {workspaceId, senderId}])),
  users: new Set(s.users ?? []),
});
const board = (o: Partial<{id: number; workspace_id: number; visibility: string; inbox_of: number | null; rev: bigint; users: number[]}>) => ({
  id: 1,
  workspace_id: 4,
  visibility: 'workspace',
  inbox_of: null,
  rev: 7n,
  users: [],
  ...o,
});
const conv = (o: Partial<{id: number; workspace_id: number; kind: string; board_id: number | null; last_seq: bigint; edit_rev: bigint; users: number[]}>) => ({
  id: 9,
  workspace_id: 4,
  kind: 'channel',
  board_id: null,
  last_seq: 12n,
  edit_rev: 3n,
  users: [],
  ...o,
});

describe('live channel names', () => {
  it('grants members the open channels and owners/admins every channel of their workspace, ending at a dot', () => {
    expect(workspaceGrant(4, 'member')).toBe('private-ws.4.open.*');
    expect(workspaceGrant(4, 'viewer')).toBe('private-ws.4.open.*');
    expect(workspaceGrant(4, 'admin')).toBe('private-ws.4.*');
    expect(workspaceGrant(4, 'owner')).toBe('private-ws.4.*');
    // A member's grant never covers a private board's channel or the admin chat.
    const member = workspaceGrant(4, 'member').slice(0, -1);
    expect(boardChannel(4, 1, 'private').startsWith(member)).toBe(false);
    expect(adminChatChannel(4).startsWith(member)).toBe(false);
    expect(boardChannel(4, 1, 'workspace').startsWith(member)).toBe(true);
    expect(workspaceChatChannel(4).startsWith(member)).toBe(true);
    // Workspace 40's channels are not workspace 4's.
    expect(boardChannel(40, 1, 'workspace').startsWith('private-ws.4.')).toBe(false);
    for (const name of [userChannel(17), boardChannel(4, 1, 'public'), adminChatChannel(4)]) expect(name).toMatch(/^private-[A-Za-z0-9_\-=@,.;:]{1,156}$/);
  });
});

describe('plan: who is told', () => {
  it('a visible board: its workspace channel and its guests only', () => {
    const out = plan(scope({boards: [[1, 4]]}), [board({users: [55]})], []);
    expect(out).toEqual([{channels: ['private-ws.4.open.board.1', 'private-user.55'], event: LIVE_EVENTS.board, data: {boardId: 1, rev: '7'}}]);
  });

  it('a private board: the admin channel and its seats, never the members channel', () => {
    const [d] = plan(scope({boards: [[1, 4]]}), [board({visibility: 'private', users: [21, 22]})], []);
    expect(d!.channels).toEqual(['private-ws.4.admin.board.1', 'private-user.21', 'private-user.22']);
    expect(d!.channels.some(c => c.includes('.open.'))).toBe(false);
  });

  it('an Inbox: its owner only', () => {
    const [d] = plan(scope({boards: [[1, 4]]}), [board({inbox_of: 30, users: [30]})], []);
    expect(d!.channels).toEqual(['private-user.30']);
  });

  it('a board gone, or now in another workspace: nothing', () => {
    expect(plan(scope({boards: [[1, 4]]}), [], [])).toEqual([]);
    expect(plan(scope({boards: [[1, 4]]}), [board({workspace_id: 5})], [])).toEqual([]);
  });

  it('chat: a channel to the workspace, a DM to its members, a board chat by its board, counters only', () => {
    const s = scope({conversations: [[9, 4, 21], [10, 4, null], [11, 4, null], [12, 4, null]]});
    const out = plan(
      s,
      [board({id: 3, visibility: 'private', users: [21]}), board({id: 6, users: [55]})],
      [conv({}), conv({id: 10, kind: 'dm', users: [21, 22]}), conv({id: 11, kind: 'board', board_id: 3}), conv({id: 12, kind: 'board', board_id: 6})]
    );
    expect(out.map(d => d.channels)).toEqual([
      ['private-ws.4.open.chat'],
      ['private-user.21', 'private-user.22'],
      ['private-ws.4.admin.chat', 'private-user.21'],
      ['private-ws.4.open.chat', 'private-user.55'],
    ]);
    expect(out[0]!.data).toEqual({conversationId: 9, workspaceId: 4, lastSeq: 12, editRev: 3, senderId: 21});
    expect(out.every(d => d.event === LIVE_EVENTS.chat)).toBe(true);
  });

  it('a board chat of an Inbox, or of a board not read: nothing', () => {
    const s = scope({conversations: [[11, 4, null], [12, 4, null]]});
    expect(plan(s, [board({id: 3, inbox_of: 30})], [conv({id: 11, kind: 'board', board_id: 3}), conv({id: 12, kind: 'board', board_id: 99})])).toEqual([]);
  });

  it('notifications: each person on their own channel, no data', () => {
    expect(plan(scope({users: [3, 4]}), [], [])).toEqual([{channels: ['private-user.3', 'private-user.4'], event: LIVE_EVENTS.notification, data: {}}]);
  });
});

describe('batches: the platform limits', () => {
  const many = (n: number) => Array.from({length: n}, (_, i) => `private-user.${i + 1}`);

  it('at most 100 channels an event and 100 deliveries a call', () => {
    const calls = batches([
      {channels: many(250), event: 'x', data: {}},
      {channels: many(30), event: 'y', data: {}},
    ]);
    for (const call of calls) {
      expect(call.reduce((n, e) => n + (e.channels as string[]).length, 0)).toBeLessThanOrEqual(100);
      for (const e of call) expect((e.channels as string[]).length).toBeLessThanOrEqual(100);
    }
    expect(calls.flat().reduce((n, e) => n + (e.channels as string[]).length, 0)).toBe(280);
  });

  it('stops at MAX_DELIVERIES', () => {
    const calls = batches([{channels: many(MAX_DELIVERIES + 300), event: 'x', data: {}}]);
    expect(calls.flat().reduce((n, e) => n + (e.channels as string[]).length, 0)).toBe(MAX_DELIVERIES);
  });
});
