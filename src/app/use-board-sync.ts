import {type QueryClient, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef} from 'react';

import {ApiError, type BoardData, call, type Delta} from './api';
import {applyChanges, isOlderRev} from './board-state';
import {type LiveBoard, SAFETY_POLL_MS, useLiveBoard} from './live';

/**
 * Board sync (SPEC §8). The ONLY place that knows the transport.
 *
 * PERF-1: while the board's realtime channel is joined (src/app/live.ts), a `board.changed` event newer than what we
 * hold fetches the delta at once and the poll below runs only every SAFETY_POLL_MS as a safety net; when realtime is
 * off or down, the board polls exactly as described here.
 *
 * Every ~5 s (while the tab is visible) ask `GET /boards/:id/changes?since=<our rev>`: when nothing moved the server
 * answers an empty delta from its one access read; otherwise merge the delta into the cached board. Never applies a poll
 * while one of our own writes is in flight (the answer could predate it); errors back off (5, 10, 20 … 60 s);
 * a hidden tab polls nothing and checks at once when it comes back.
 */
let inflight = 0;
/** Counts every write that STARTS or ENDS: a poll that saw it change while it was fetching drops its answer. */
let writeGen = 0;
/** Wrap every write: `await tracked(() => call(...))`. */
export async function tracked<T>(run: () => Promise<T>): Promise<T> {
  inflight += 1;
  writeGen += 1;
  try {
    return await run();
  } finally {
    inflight -= 1;
    writeGen += 1;
    if (inflight === 0) for (const done of settledWaiters.splice(0)) done();
  }
}

let settledWaiters: (() => void)[] = [];
/** Resolves once no write is in flight (at once if none is), or after `maxMs` so a stuck request never blocks a sync. */
function writesSettled(maxMs = 10_000): Promise<void> {
  if (inflight === 0) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      window.clearTimeout(timer);
      settledWaiters = settledWaiters.filter(w => w !== done);
      resolve();
    };
    const timer = window.setTimeout(done, maxMs);
    settledWaiters.push(done);
  });
}

/**
 * Someone changed a card that is open in its panel: re-read the panel and its activity, so a comment, a custom field or
 * a move by anyone shows at once, as in Trello, without reopening the card. A card whose rev the panel already holds
 * (our own write, already folded in) is left alone. `null`: the delta was too big to list its cards, so every open
 * card is re-read. Only cards with a panel on screen cost a request.
 */
export function refreshOpenCards(queryClient: QueryClient, delta: Pick<Delta, 'cards' | 'removed'> | null) {
  // ['card', id] is the panel (cards/use-card.ts `cardDetailQuery`), ['card-activity', id] its activity.
  for (const query of queryClient.getQueryCache().findAll({queryKey: ['card'], type: 'active'})) {
    const id = query.queryKey[1];
    if (typeof id !== 'number') continue;
    if (delta) {
      const changed = delta.cards.find(c => c.id === id);
      const held = (query.state.data as {card?: {rev?: string}} | undefined)?.card?.rev;
      if (!changed && !delta.removed?.includes(id)) continue;
      if (changed?.rev && held === changed.rev) continue;
    }
    void queryClient.invalidateQueries({queryKey: ['card', id], exact: true});
    void queryClient.invalidateQueries({queryKey: ['card-activity', id]});
  }
}

/** True from drag start to drop/cancel: no delta is applied while a card or lane is held (the draft would jump). */
let paused = false;
export function pauseBoardSync(on: boolean) {
  paused = on;
}

/**
 * Right after one of our own writes that the client cannot apply by itself (bulk actions, moving a lane's cards):
 * fetch the delta now instead of reloading the whole board. A reload re-caps every lane at its first page (the
 * "Load more" pages are lost) and re-fires a page request per lane; the delta changes only what moved.
 * Another write in flight, or one that started while the delta was on its way (its answer could predate it): wait
 * for the writes to settle and ask again, a few times; then reload, as do a too-big delta and an error. Never leaves
 * the result to the poll, which can be 15 s away on a quiet board. Call it AFTER `tracked(...)` has settled.
 */
export async function syncBoardNow(queryClient: QueryClient, boardId: number) {
  const key = ['board', boardId];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await writesSettled();
    const data = queryClient.getQueryData<BoardData>(key);
    if (!data) return;
    const gen = writeGen;
    try {
      const delta = await call<Delta>('GET', `/boards/${boardId}/changes?since=${data.board.rev}`);
      if (inflight > 0 || gen !== writeGen) continue;
      if (delta.truncated) await queryClient.invalidateQueries({queryKey: key});
      else queryClient.setQueryData<BoardData>(key, current => (current ? applyChanges(current, delta) : current));
      refreshOpenCards(queryClient, delta.truncated ? null : delta);
      return;
    } catch {
      break;
    }
  }
  await queryClient.invalidateQueries({queryKey: key});
}

const BASE_MS = 5000;
/** PERF-1: the shortest gap between two event-driven checks of one board. */
const MIN_EVENT_GAP_MS = 1000;
const MAX_MS = 60_000;
const MINUTE = 60_000;
/**
 * The poll interval before error backoff. Quiet board: after ~1 min of unchanged polls every 10 s, after ~5 min every
 * 15 s. Nobody at the screen (no pointer, key, wheel or touch input): every 30 s after 5 min, every 60 s after 15 min,
 * even while others keep the board busy (a wall screen). The slower of the two wins; input or a change resets them.
 */
export function idleBaseMs(idlePolls: number, inputIdleMs = 0): number {
  const quiet = idlePolls >= 40 ? 15_000 : idlePolls >= 12 ? 10_000 : BASE_MS;
  const away = inputIdleMs >= 15 * MINUTE ? 60_000 : inputIdleMs >= 5 * MINUTE ? 30_000 : 0;
  return Math.max(quiet, away);
}
/** Input that ends an away spell at once when the poll had slowed down for it. */
const INPUT_EVENTS = ['pointerdown', 'keydown', 'pointermove', 'wheel', 'touchstart'] as const;

export function useBoardSync(boardId: number, board: LiveBoard | null = null) {
  const queryClient = useQueryClient();
  /** The newest rev an event announced; the poll is owed until the cached board has it. */
  const announced = useRef<string | null>(null);
  /** Set by the effect: check now (an event, or live switching on or off). */
  const kick = useRef<() => void>(() => undefined);
  const live = useLiveBoard(board, rev => {
    const held = queryClient.getQueryData<BoardData>(['board', boardId])?.board.rev;
    if (held !== undefined && !isOlderRev(held, rev)) return; // already have it (our own write, or a delta raced it)
    if (announced.current === null || isOlderRev(announced.current, rev)) announced.current = rev;
    kick.current();
  });
  const liveRef = useRef(live);
  liveRef.current = live;
  useEffect(() => {
    // Back on the push (catch up what the socket missed) or off it (back to the normal pace): check now.
    kick.current();
  }, [live]);
  useEffect(() => {
    const key = ['board', boardId];
    let timer: number | undefined;
    let stopped = false;
    let failures = 0;
    let running = false;
    let idle = 0;
    let lastInput = Date.now();
    /** An event came while a check was running: check again right after it. */
    let again = false;
    /** When the last poll started: a wake right after it (visibilitychange then focus, or focus from devtools) is skipped. */
    let lastRun = 0;

    /** An announced rev the cached board does not have yet. */
    const owed = () => {
      const want = announced.current;
      if (want === null) return false;
      const held = queryClient.getQueryData<BoardData>(key)?.board.rev;
      if (held !== undefined && !isOlderRev(held, want)) {
        announced.current = null;
        return false;
      }
      return true;
    };
    const schedule = () => {
      if (stopped) return;
      window.clearTimeout(timer);
      const normal = Math.min(MAX_MS, idleBaseMs(idle, Date.now() - lastInput) * 2 ** failures) + Math.random() * 1000;
      // Pushed and nothing owed: the safety poll. Owed (a write or a drag held the event back): the normal pace.
      const delay = again && owed() ? MIN_EVENT_GAP_MS : liveRef.current && !owed() ? Math.max(normal, SAFETY_POLL_MS + Math.random() * 5000) : normal;
      again = false;
      timer = window.setTimeout(tick, delay);
    };

    async function tick() {
      if (stopped || running) return;
      running = true;
      lastRun = Date.now();
      try {
        await run();
      } finally {
        running = false;
      }
      schedule();
    }

    async function run() {
      if (document.hidden || inflight > 0 || paused) return;
      const data = queryClient.getQueryData<BoardData>(key);
      if (!data) return;
      const gen = writeGen;
      try {
        // ONE request: the server answers an empty delta from its access read alone when nothing moved.
        const delta = await call<Delta>('GET', `/boards/${boardId}/changes?since=${data.board.rev}`);
        failures = 0;
        const moved = delta.rev !== data.board.rev;
        idle = moved ? 0 : idle + 1;
        if (moved && inflight === 0 && !paused && gen === writeGen) {
          if (delta.truncated) await queryClient.invalidateQueries({queryKey: key});
          else queryClient.setQueryData<BoardData>(key, current => (current ? applyChanges(current, delta) : current));
          refreshOpenCards(queryClient, delta.truncated ? null : delta);
        }
      } catch (error) {
        failures = Math.min(failures + 1, 4);
        // Lost access (or the board is gone): reload so the screen shows its own answer.
        if (error instanceof ApiError && error.status === 401) {
          // Signed out: stop polling; the shell re-checks who is signed in and sends them to sign in.
          stopped = true;
          void queryClient.invalidateQueries({queryKey: ['me']});
          return;
        }
        if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
          stopped = true;
          void queryClient.invalidateQueries({queryKey: key});
          return;
        }
      }
    }

    const wake = () => {
      if (document.hidden || stopped || Date.now() - lastRun < 2000) return;
      window.clearTimeout(timer);
      idle = 0;
      void tick();
    };
    // An event (or live switching): now, unless a check is running (it re-schedules when done, owed or not). A hidden
    // tab reads nothing; coming back wakes it.
    kick.current = () => {
      if (stopped) return;
      if (running) {
        again = true; // the running check may predate the event: one more right after it, if still owed
        return;
      }
      window.clearTimeout(timer);
      if (document.hidden) return schedule();
      // A busy board (an import, a bulk action, many hands) sends many events: at most one check a second, so every
      // viewer's reads stay bounded however fast the board changes.
      const wait = lastRun + MIN_EVENT_GAP_MS - Date.now();
      if (wait > 0) timer = window.setTimeout(tick, wait);
      else void tick();
    };
    // Back at the screen after an away spell (the poll had slowed for it): check at once, then the normal pace.
    const onInput = () => {
      const away = Date.now() - lastInput >= 5 * MINUTE;
      lastInput = Date.now();
      if (away) wake();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    for (const name of INPUT_EVENTS) window.addEventListener(name, onInput, {passive: true});
    schedule();
    return () => {
      stopped = true;
      kick.current = () => undefined;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      for (const name of INPUT_EVENTS) window.removeEventListener(name, onInput);
    };
  }, [boardId, queryClient]);
}
