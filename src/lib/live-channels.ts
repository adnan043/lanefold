/**
 * PERF-1: the realtime channel names, shared by the server (who is told, `src/server/live.ts`; who may listen,
 * `src/server/routes/realtime.ts`) and the browser (`src/app/live.ts`). docs/agent/realtime.md.
 *
 * Every channel is `private-`: a token from our own route grants it. The grants follow boardAccess() exactly:
 *
 *   private-user.<id>               that person only: their bell, their DMs and groups, and the boards they reach
 *                                   through a seat the workspace-wide channels below do not cover (a private board,
 *                                   a guest seat, their Inbox)
 *   private-ws.<ws>.open.<…>        every member of workspace <ws> (viewers too): its workspace-visible boards and
 *                                   its chat channels, which every member may read
 *   private-ws.<ws>.admin.<…>       its owners and admins only: its private boards (they see every one)
 *
 * The token grants `private-ws.<ws>.open.*` to members and `private-ws.<ws>.*` to owners and admins. Events carry ids
 * and counters only (a rev, a seq), never a title, a name or a body: the browser re-fetches what changed from the
 * routes that check access again.
 */

export const userChannel = (userId: number) => `private-user.${userId}`;

/** The grant of a workspace member: owners and admins also get the `admin` channels. */
export const workspaceGrant = (workspaceId: number, role: string) =>
  role === 'owner' || role === 'admin' ? `private-ws.${workspaceId}.*` : `private-ws.${workspaceId}.open.*`;

/** Every member of the workspace may read every chat channel of it. */
export const workspaceChatChannel = (workspaceId: number) => `private-ws.${workspaceId}.open.chat`;
/** Owners and admins: the chats of the workspace's private boards. */
export const adminChatChannel = (workspaceId: number) => `private-ws.${workspaceId}.admin.chat`;

/** The board's workspace-wide channel: its members for a visible board, its owners and admins for a private one. */
export function boardChannel(workspaceId: number, boardId: number, visibility: string): string {
  return visibility === 'private' ? `private-ws.${workspaceId}.admin.board.${boardId}` : `private-ws.${workspaceId}.open.board.${boardId}`;
}

/** Events (docs/agent/realtime.md "Event names"). */
export const LIVE_EVENTS = {
  /** `{boardId, rev}`: the board moved to `rev`; GET /boards/:id/changes?since= has the delta. */
  board: 'board.changed',
  /** `{conversationId, workspaceId, lastSeq, editRev, senderId?}`: a conversation moved (the pulse's numbers). */
  chat: 'chat.moved',
  /** `{}`: the person has a new notification; GET /notifications/unread-count has the count. */
  notification: 'notification.new',
} as const;

export type BoardEvent = {boardId: number; rev: string};
export type ChatEvent = {conversationId: number; workspaceId: number; lastSeq: number; editRev: number; senderId?: number | null};
