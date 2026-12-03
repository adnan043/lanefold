import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState, useSyncExternalStore} from 'react';

import {useChannel, useRealtimeStatus} from '../platform/realtime-client';
import {useMe} from '../portal/shared';
import {
  adminChatChannel,
  type BoardEvent,
  boardChannel,
  type ChatEvent,
  LIVE_EVENTS,
  userChannel,
  workspaceChatChannel,
} from '../lib/live-channels';
import {realtimeUsable} from './api';
import type {PulseItem} from './chat/api';

/**
 * PERF-1: live updates from the platform's realtime (docs/agent/realtime.md), with polling as the safety net.
 *
 * While this tab is connected and its channels are joined ("live"), the board, the chat pulse and the bell poll only
 * every `SAFETY_POLL_MS` (anything missed while a socket blinked is caught up there, and on every reconnect); events
 * make them read at once. Not live (Realtime off for the site, local development, a socket that will not open, a
 * channel the token does not grant yet): they poll exactly as before. An event is only a hint: the screens re-read
 * through the routes that check access again.
 *
 * Realtime off is found out ONCE per page: the token route answers 404 `realtime_off` and nothing ever connects (the
 * helper would otherwise retry a socket the platform refuses).
 */

/** The slow poll that runs while live: nothing is lost if an event is. */
export const SAFETY_POLL_MS = 60_000;

/* ------------------------------------------------------------------------------- is realtime on for this site */

type Enabled = 'unknown' | 'on' | 'off';
let enabled: Enabled = 'unknown';
let probe: Promise<void> | null = null;
const enabledListeners = new Set<() => void>();
const setEnabled = (value: Enabled) => {
  enabled = value;
  for (const fn of enabledListeners) fn();
};

/** Asks our token route once per page, as the helper will (`realtimeUsable`): anything but a token is off. */
function ensureProbe() {
  probe ??= realtimeUsable().then(ok => setEnabled(ok ? 'on' : 'off'));
}

function useEnabled(): boolean {
  useEffect(ensureProbe, []);
  return (
    useSyncExternalStore(
      fn => {
        enabledListeners.add(fn);
        return () => enabledListeners.delete(fn);
      },
      () => enabled,
      () => 'unknown' as Enabled
    ) === 'on'
  );
}

/* ----------------------------------------------------------------------- live right now (for the poll timers) */

/** The shell's own channel is joined on an open socket: the bell and the pulse may slow down. */
let personalLive = false;
/** For `refetchInterval` functions: true while the bell and the pulse are pushed. */
export const isLive = () => personalLive;

/** Joins `channel` (null: nothing) and reports whether it was refused (no grant yet, a token problem). */
function useJoined(channel: string | null, event: string, onEvent: (data: unknown) => void): boolean {
  const [refused, setRefused] = useState<string | null>(null);
  useChannel(channel, event, data => onEvent(data), {onError: () => setRefused(channel)});
  return channel !== null && refused !== channel;
}

/* ---------------------------------------------------------------------------------------------------- the shell */

const asChat = (data: unknown): ChatEvent | null => {
  const d = data as Partial<ChatEvent> | null;
  return d && typeof d.conversationId === 'number' && typeof d.lastSeq === 'number' && typeof d.editRev === 'number'
    ? (d as ChatEvent)
    : null;
};

const PULSE_KEY = ['chat', 'pulse'] as const;
const COUNT_KEY = ['notifications', 'count'] as const;

/**
 * Mounted once by the shell: the person's own channel (bell, DMs and groups, boards seated on) and the current
 * workspace's chat channel(s). A chat event patches the cached pulse in place (the counters it carries are the pulse's
 * own), so an open conversation fetches only what is new and nobody re-reads the pulse; a conversation the pulse does
 * not hold yet (a new DM, a channel just joined) re-reads it once.
 */
export function useLiveShell(workspaceId: number | null, workspaceRole: string | null) {
  const queryClient = useQueryClient();
  const me = useMe().data?.viewer.id ?? null;
  const on = useEnabled() && me !== null;
  const status = useRealtimeStatus();
  const meRef = useRef(me);
  meRef.current = me;

  const onChat = (fromOwnChannel: boolean) => (data: unknown) => {
    const e = asChat(data);
    if (!e) return;
    const items = queryClient.getQueryData<PulseItem[]>(PULSE_KEY);
    const known = items?.find(p => p.conversationId === e.conversationId);
    if (!known) {
      // A workspace channel event for a channel I am not in is not mine; my own channel only names my conversations.
      if (fromOwnChannel) void queryClient.refetchQueries({queryKey: PULSE_KEY}, {cancelRefetch: false});
      return;
    }
    if (known.lastSeq >= e.lastSeq && (known.editRev ?? 0) >= e.editRev) return;
    const mine = e.senderId != null && e.senderId === meRef.current;
    queryClient.setQueryData<PulseItem[]>(PULSE_KEY, list =>
      list?.map(p => {
        if (p.conversationId !== e.conversationId) return p;
        const lastSeq = Math.max(p.lastSeq, e.lastSeq);
        const lastReadSeq = mine ? Math.max(p.lastReadSeq, e.lastSeq) : p.lastReadSeq;
        return {...p, lastSeq, editRev: Math.max(p.editRev ?? 0, e.editRev), lastReadSeq, unread: Math.max(0, lastSeq - lastReadSeq)};
      })
    );
  };
  const own = on ? userChannel(me!) : null;
  const ownJoined = useJoined(own, LIVE_EVENTS.chat, onChat(true));
  useChannel(own, LIVE_EVENTS.notification, () => void queryClient.invalidateQueries({queryKey: COUNT_KEY}));
  const ws = on && workspaceId ? workspaceChatChannel(workspaceId) : null;
  useChannel(ws, LIVE_EVENTS.chat, onChat(false));
  const admin = on && workspaceId && (workspaceRole === 'owner' || workspaceRole === 'admin') ? adminChatChannel(workspaceId) : null;
  useChannel(admin, LIVE_EVENTS.chat, onChat(false));

  const live = on && status === 'open' && ownJoined;
  const wasLive = useRef(false);
  useEffect(() => {
    personalLive = live;
    if (live === wasLive.current) return; // the first render (not live): the queries are loading anyway
    wasLive.current = live;
    // Live again (or no longer): read now, which also re-times the polls to the new pace. Nothing pushed while the
    // socket was down is replayed, so this read is the catch-up.
    void queryClient.refetchQueries({queryKey: PULSE_KEY, type: 'active'}, {cancelRefetch: false});
    void queryClient.refetchQueries({queryKey: COUNT_KEY, type: 'active'}, {cancelRefetch: false});
  }, [live, queryClient]);
  useEffect(() => () => void (personalLive = false), []);
}

/* ---------------------------------------------------------------------------------------------------- a board */

export type LiveBoard = {id: number; workspaceId: number; visibility: string; guest?: boolean};

/**
 * The open board's events: `onRev(rev)` for each change. Returns true while they are expected to arrive (then the
 * board polls only as a safety net). A visible board's events come on the workspace channel; a private board's, a
 * guest's and an Inbox's on the person's own channel (owners and admins also hear a private board on the admin
 * channel, best effort).
 */
export function useLiveBoard(board: LiveBoard | null, onRev: (rev: string) => void): boolean {
  const me = useMe().data?.viewer.id ?? null;
  const on = useEnabled() && me !== null && board !== null;
  const status = useRealtimeStatus();
  const handler = (data: unknown) => {
    const e = data as Partial<BoardEvent> | null;
    if (board && e && e.boardId === board.id && typeof e.rev === 'string' && /^\d{1,19}$/.test(e.rev)) onRev(e.rev);
  };
  const ownJoined = useJoined(on ? userChannel(me!) : null, LIVE_EVENTS.board, handler);
  const shared = on && !board!.guest ? boardChannel(board!.workspaceId, board!.id, board!.visibility) : null;
  const sharedJoined = useJoined(shared, LIVE_EVENTS.board, handler);
  // The shared channel is the one that carries a visible board's changes: refused (a token older than the membership),
  // the board polls as before until the next token.
  const needShared = shared !== null && board!.visibility !== 'private';
  return on && status === 'open' && ownJoined && (!needShared || sharedJoined);
}
