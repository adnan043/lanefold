import {siteFetch} from '../platform/browser';
import {codeForStatus, parseRetryAfter} from './resilience';

/**
 * The Lanefold client's one way to call the Site API. Like the portal's `read()`, but it keeps the
 * server's error `code` and `fieldCodes`, so `useI18n().errorMessage(error)` can answer in the user's language.
 * Every call goes through `siteFetch` (CSRF header, one session refresh).
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly fields: Record<string, string> = {},
    readonly fieldCodes: Record<string, string> = {},
    /** Seconds the server asked us to wait (429 / 503 `Retry-After`). */
    readonly retryAfter?: number
  ) {
    super(message);
  }
}

type ErrorBody = {error?: string; message?: string; fields?: Record<string, string>; fieldCodes?: Record<string, string>} | null;

/**
 * DATA-6: a write the server turned away as `busy` (503: its board's lock was held past the server's short wait, or a
 * serialization or deadlock failure) wrote nothing, its transaction was rolled back, so it is sent ONCE more, the
 * same body (same client ids), after a short random pause that spreads a burst. Reads are retried by TanStack Query.
 */
export const busyRetryDelayMs = () => 300 + Math.random() * 700;

export async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const send = () =>
    siteFetch(`/site-api${path}`, {
      method,
      ...(body === undefined ? {} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}),
    });
  let res: Response;
  try {
    res = await send();
    if (res.status === 503 && method !== 'GET') {
      const first = (await res.clone().json().catch(() => null)) as ErrorBody;
      if (first?.error === 'busy') {
        await new Promise(resolve => setTimeout(resolve, busyRetryDelayMs()));
        res = await send();
      }
    }
  } catch {
    throw new ApiError('We could not reach the server.', 0, 'network');
  }
  const data = (await res.json().catch(() => null)) as (ErrorBody & T) | null;
  if (!res.ok) {
    // A bare status (managed guard, proxy, platform outage) still maps to an `errors.*` key.
    throw new ApiError(
      data?.message ?? `Request failed (${res.status})`,
      res.status,
      data?.error ?? codeForStatus(res.status),
      data?.fields,
      data?.fieldCodes,
      parseRetryAfter(res.headers.get('retry-after'))
    );
  }
  return data as T;
}

/**
 * PERF-1: may this page use live updates? Asks the realtime token route EXACTLY the way the platform's browser helper
 * will (`src/platform/realtime-client.ts`: a plain same-origin POST with the cookies, no CSRF header), so the answer
 * is the helper's own: Realtime off (404), signed out (401), local development (its stand-in token), or the editor
 * Preview, whose gateway drops cookies so the helper could never sign its socket. Only `true` lets src/app/live.ts
 * connect; otherwise nothing connects and the app keeps polling. The one plain `fetch` here mirrors the managed helper
 * on purpose; it sends nothing but the request itself.
 */
export async function realtimeUsable(): Promise<boolean> {
  try {
    const res = await fetch('/site-api/realtime/token', {method: 'POST', credentials: 'same-origin', headers: {accept: 'application/json'}});
    if (!res.ok) return false;
    const body = (await res.json().catch(() => null)) as {token?: unknown} | null;
    return typeof body?.token === 'string' && body.token !== '' && body.token !== 'local-development';
  } catch {
    return false;
  }
}

/**
 * Item 20 ("Download with files"): reads a short storage link the server just handed out (export-files.ts). A plain
 * `fetch` on purpose: NO credentials and NO headers, so neither the session cookie nor the Preview's session header
 * (`siteFetch`) ever reaches the storage host. Only for links from the Site API; never for anything else.
 */
export async function fetchStorageLink(url: string, signal?: AbortSignal): Promise<Response> {
  if (!/^https:\/\//.test(url) && !url.startsWith('/site-api/dev-files/')) throw new ApiError('That link is not a storage link.', 0, 'network');
  try {
    return await fetch(url, {credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal});
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError('We could not reach the file storage.', 0, 'network');
  }
}

/** Wire shapes (`src/server/routes/boards.ts`). Revisions are strings (bigint). */
export type WorkspaceT = {
  id: number;
  name: string;
  slug: string;
  plan: string;
  memberCount: number;
  role: string;
  /** REQ-3: over the plan's member limit, the workspace becomes read-only at this time (null: no grace clock). */
  graceUntil?: string | null;
};
export type BoardSummary = {
  id: number;
  name: string;
  visibility: string;
  bgKind: string;
  bgColor1: string;
  bgColor2: string;
  bgAngle: number;
  bgPattern: string;
  /** The uploaded background photo's address (`/site-api/boards/:id/background?v=`), or null. Shown when `bgKind` is `image`. */
  bgImage?: string | null;
  starred: boolean;
  /** From the workspace's board list: may I archive it (board admin) / duplicate it (writer, workspace member+)? */
  canAdmin?: boolean;
  canCopy?: boolean;
};
export type CardT = {
  id: number;
  /** Short number within the board (#42); null for a card made before numbers existed. */
  number?: number | null;
  laneId: number;
  title: string;
  position: string;
  priority: string;
  dueDate: string | null;
  /** The exact due instant (ISO) when the card has a due time; overdue then means "this instant has passed". */
  dueAt?: string | null;
  /** Optional start day and creation day (`YYYY-MM-DD`): the Timeline draws start-to-due bars from them. */
  startDate?: string | null;
  createdAt?: string;
  completed: boolean;
  checklistTotal: number;
  checklistDone: number;
  commentCount: number;
  attachmentCount: number;
  archived: boolean;
  rev?: string;
  /** Card face extras (the board answer only; a card patch never carries them, so they survive a merge). */
  labels?: {id: number; name: string; colorHex: string}[];
  labelCount?: number;
  members?: {id: number; name: string}[];
  memberCount?: number;
  coverAttachmentId?: number | null;
  /** A colour cover (src/lib/card-cover.ts) instead of an image, and whether it fills the card; null = none. */
  coverColor?: string | null;
  coverFull?: boolean;
  /** When the card came into its list (ISO): card aging counts from it (boards/card-aging.ts). */
  laneEnteredAt?: string;
  /** Votes on the card (docs/product/features/card-voting.md); shown only while the board's Voting is on. */
  voteCount?: number;
  /** A face extra (board answer, lane pages, deltas): the viewer voted on this card. */
  votedByMe?: boolean;
  /** Face extras for sub-cards (docs/product/features/sub-cards.md): the parent on this board, and done / total open sub-cards. */
  parentId?: number | null;
  subTotal?: number;
  subDone?: number;
};
export type LaneT = {
  id: number;
  name: string;
  position: string;
  colorHex: string | null;
  wipLimit: number | null;
  cardCount: number;
  collapsed: boolean;
  archived: boolean;
  rev: string;
  /** This person's own flags (the board answer only; a delta never carries them, so they survive a merge). */
  pinned?: boolean;
  watching?: boolean;
  cards: CardT[];
  /** False for a lane the answer left empty (the card cap): it loads its first cards when shown. */
  loaded: boolean;
  hasMore: boolean;
};
export type BoardT = {
  id: number;
  workspaceId: number;
  name: string;
  visibility: string;
  bgKind: string;
  bgColor1: string;
  bgColor2: string;
  bgAngle: number;
  bgPattern: string;
  /** The uploaded background photo's address, or null. Shown when `bgKind` is `image`. */
  bgImage?: string | null;
  /** Card numbers (#n) show on card faces (a board setting, off by default). */
  cardNumbers?: boolean;
  /** Card aging: cards that sit in one list fade on the board (a board setting, off by default). */
  cardAging?: boolean;
  /** Voting on cards (a board setting, off by default): docs/product/features/card-voting.md. */
  voting?: boolean;
  archived: boolean;
  rev: string;
  starred: boolean;
  /** Board watch: the viewer hears about every card on this board (their own flag). */
  watching?: boolean;
  role: 'admin' | 'member' | 'viewer';
  canWrite: boolean;
  canAdmin: boolean;
  /** Not a member of the board's workspace: sees only the boards they were added to (no search or workspace pages). */
  guest?: boolean;
};
/**
 * A mirror on this board (docs/product/features/card-links.md): another board's card shown in one of this board's
 * lists. `source` null: a card the viewer can't open (nothing of it is sent). Not a card of this board: never in a
 * lane's `cards`, its counts or the views other than the Board view.
 */
export type MirrorT = {
  id: number;
  laneId: number;
  position: string;
  source: {cardId: number; boardId: number; boardName: string; card: CardT} | null;
};
export type BoardData = {board: BoardT; lanes: LaneT[]; mirrors?: MirrorT[]};
/** The board fields a delta carries (name, visibility, background, and the caller's own role). */
export type BoardDelta = Pick<BoardT, 'name' | 'visibility' | 'bgKind' | 'bgColor1' | 'bgColor2' | 'bgAngle' | 'bgPattern' | 'bgImage' | 'cardNumbers' | 'cardAging' | 'voting' | 'role' | 'canWrite' | 'canAdmin'>;
/** `removed`: ids of cards that left this board for another one in the range (they are not in `cards`). */
export type Delta = {rev: string; archived: boolean; truncated: boolean; board?: BoardDelta; lanes: Omit<LaneT, 'cards' | 'loaded' | 'hasMore'>[]; cards: CardT[]; removed?: number[]; /** Every change sends the board's mirrors again, in full. */ mirrors?: MirrorT[]};

/** `GET /site-api/memberships` rows (`src/server/routes/checkout.ts`). `workspaceId` scopes a row to a workspace's plan. */
export type MembershipT = {
  subscriptionId: string;
  priceKey: string;
  mode: string;
  status: string;
  workspaceId?: number | null;
  currentPeriodEnd: string | null;
  accessEndsAt: string | null;
  /** Whether this viewer may cancel it: the workspace's owner, or the admin who bought it. */
  canCancel?: boolean;
};

/** `api.<route>`: the memberships calls, typed once. */
export const api = {
  memberships: {
    list: () => call<{memberships: MembershipT[]}>('GET', '/memberships').then(r => r.memberships),
    cancel: (subscriptionId: string, atPeriodEnd = true) =>
      call<{ok: true; accessEndsAt: string | null}>('POST', `/memberships/${encodeURIComponent(subscriptionId)}/cancel`, {atPeriodEnd}),
  },
};
