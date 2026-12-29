/**
 * Webhook events and their payload (roadmap item 12, docs/product/features/webhooks.md "Events", "Payload").
 *
 * An event is recorded as ids and flags only (`WebhookEvent`, kept in `webhook_deliveries.event`); the JSON body is
 * built from the card as it is when the delivery is sent (`buildPayload`). The payload NEVER holds an email address,
 * a description's or comment's text, an attachment or any token: a changed description is the flag
 * `descriptionChanged: true`, a comment is its id. Pure: no I/O.
 */

/** Every event an endpoint can ask for, with its bit in `webhook_endpoints.events`. Never renumber a bit. */
export const WEBHOOK_EVENTS = {
  'card.created': 1,
  'card.updated': 2,
  'card.moved': 4,
  'card.completed': 8,
  'card.reopened': 16,
  'card.archived': 32,
  'comment.created': 64,
} as const;
export type WebhookEventType = keyof typeof WEBHOOK_EVENTS;
export const WEBHOOK_EVENT_TYPES = Object.keys(WEBHOOK_EVENTS) as WebhookEventType[];
export const ALL_EVENTS_MASK = WEBHOOK_EVENT_TYPES.reduce((mask, type) => mask | WEBHOOK_EVENTS[type], 0);
/** "Send test event": delivered whatever the endpoint's events and board. */
export const TEST_EVENT = 'webhook.test';
export const PAYLOAD_VERSION = 1;

/** The fields `card.updated` names (`changes`). Labels and members are their own changes. */
export const CARD_CHANGES = ['title', 'description', 'dueDate', 'priority', 'labels', 'members'] as const;
export type CardChange = (typeof CARD_CHANGES)[number];

export const isEventType = (value: unknown): value is WebhookEventType => typeof value === 'string' && value in WEBHOOK_EVENTS;

export function maskOf(types: readonly WebhookEventType[]): number {
  return types.reduce((mask, type) => mask | WEBHOOK_EVENTS[type], 0);
}

export function typesOf(mask: number): WebhookEventType[] {
  return WEBHOOK_EVENT_TYPES.filter(type => (mask & WEBHOOK_EVENTS[type]) !== 0);
}

/** What a card write reports (the route knows these after its commit). */
export type WebhookEventInput = {
  type: WebhookEventType;
  workspaceId: number;
  boardId: number;
  cardId: number;
  actorId: number | null;
  /** card.moved: the list it left and the list it is in now. */
  fromListId?: number;
  toListId?: number;
  /** card.updated: what changed. */
  changes?: readonly CardChange[];
  /** comment.created: the comment's id (never its text). */
  commentId?: number;
};

/** What is stored per delivery (`webhook_deliveries.event`): the input plus the event's id and time. */
export type WebhookEvent = Omit<WebhookEventInput, 'type'> & {id: string; type: WebhookEventType | typeof TEST_EVENT; occurredAt: string};

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const EVENT_ID = /^evt_[A-Za-z0-9_-]{8,36}$/;

/** Reads a stored event back; null when it is not one this code wrote (it is then skipped, never sent half-built). */
export function readEvent(raw: unknown): WebhookEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== 'string' || !EVENT_ID.test(e.id)) return null;
  if (!(isEventType(e.type) || e.type === TEST_EVENT)) return null;
  if (typeof e.occurredAt !== 'string' || Number.isNaN(Date.parse(e.occurredAt))) return null;
  if (!isId(e.workspaceId)) return null;
  const test = e.type === TEST_EVENT;
  // A test event has no card: board and card are 0.
  if (!test && (!isId(e.boardId) || !isId(e.cardId))) return null;
  if (!(e.actorId === null || isId(e.actorId))) return null;
  const out: WebhookEvent = {
    id: e.id,
    type: e.type,
    occurredAt: e.occurredAt,
    workspaceId: e.workspaceId,
    boardId: test ? 0 : (e.boardId as number),
    cardId: test ? 0 : (e.cardId as number),
    actorId: e.actorId,
  };
  if (isId(e.fromListId)) out.fromListId = e.fromListId;
  if (isId(e.toListId)) out.toListId = e.toListId;
  if (isId(e.commentId)) out.commentId = e.commentId;
  if (Array.isArray(e.changes)) out.changes = CARD_CHANGES.filter(change => (e.changes as unknown[]).includes(change));
  return out;
}

/** What the payload needs, loaded by the sender in a few batched reads. */
export type PayloadContext = {
  workspace: {id: number; name: string};
  board: {id: number; name: string} | null;
  card: {
    id: number;
    number: number | null;
    title: string;
    list: {id: number; name: string};
    dueDate: Date | null;
    dueAt: Date | null;
    completedAt: Date | null;
    archivedAt: Date | null;
  } | null;
  actor: {id: number; name: string} | null;
  /** The app's origin for the card link (`https://<site>`). */
  origin: string;
};

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * The JSON body, `version: 1`. Fields are chosen one by one (never a row spread), so nothing else can leak into it.
 * For a test event, `board` and `card` are null.
 */
export function buildPayload(event: WebhookEvent, ctx: PayloadContext): Record<string, unknown> {
  const origin = ctx.origin.replace(/\/+$/, '');
  const card = ctx.card
    ? {
        id: ctx.card.id,
        number: ctx.card.number,
        title: ctx.card.title,
        list: {id: ctx.card.list.id, name: ctx.card.list.name},
        url: `${origin}/app/b/${ctx.board?.id ?? event.boardId}/c/${ctx.card.id}`,
        dueDate: day(ctx.card.dueDate),
        dueAt: ctx.card.dueAt ? ctx.card.dueAt.toISOString() : null,
        completed: ctx.card.completedAt !== null,
        archived: ctx.card.archivedAt !== null,
      }
    : null;
  const body: Record<string, unknown> = {
    version: PAYLOAD_VERSION,
    id: event.id,
    type: event.type,
    occurredAt: event.occurredAt,
    workspace: {id: ctx.workspace.id, name: ctx.workspace.name},
    board: ctx.board ? {id: ctx.board.id, name: ctx.board.name} : null,
    card,
    actor: ctx.actor ? {id: ctx.actor.id, name: ctx.actor.name} : null,
  };
  if (event.type === 'card.moved') {
    body.from = event.fromListId ? {listId: event.fromListId} : null;
    body.to = event.toListId ? {listId: event.toListId} : null;
  }
  if (event.type === 'card.updated') {
    const changes = event.changes ?? [];
    body.changes = changes;
    body.descriptionChanged = changes.includes('description');
  }
  if (event.type === 'comment.created') body.comment = event.commentId ? {id: event.commentId} : null;
  if (event.type === TEST_EVENT) body.test = true;
  return body;
}

const same = (a: unknown, b: unknown) => {
  const x = a instanceof Date ? a.getTime() : (a ?? null);
  const y = b instanceof Date ? b.getTime() : (b ?? null);
  return x === y;
};

/**
 * The fields of a write whose value really changed, against the card as read before the write (same transaction).
 * A field the `before` read does not hold counts as changed (never hides a change).
 */
export function changedFields(fields: Readonly<Record<string, unknown>>, before: Readonly<Record<string, unknown>> | null | undefined): string[] {
  return Object.keys(fields).filter(key => fields[key] !== undefined && !(before && key in before && same(fields[key], before[key])));
}

/** Which of a card write's fields `card.updated` reports (the routes' field names -> CARD_CHANGES). */
export function changesOf(fields: readonly string[]): CardChange[] {
  const map: Record<string, CardChange> = {title: 'title', descriptionMd: 'description', dueDate: 'dueDate', dueAt: 'dueDate', priority: 'priority'};
  const out = new Set<CardChange>();
  for (const field of fields) if (map[field]) out.add(map[field]);
  return CARD_CHANGES.filter(change => out.has(change));
}

/**
 * Roadmap item 12: the webhook events of one card write (PATCH /cards/:id and the card panel's details route): completed or
 * reopened when that changed, and `card.updated` naming the fields that `card.updated` reports (others send nothing).
 */
export function cardChangeEvents(
  card: {workspaceId: number; boardId: number; cardId: number},
  actorId: number,
  fields: readonly string[],
  state: {justCompleted: boolean; justReopened: boolean},
): WebhookEventInput[] {
  const base = {...card, actorId};
  const out: WebhookEventInput[] = [];
  if (state.justCompleted) out.push({...base, type: 'card.completed'});
  if (state.justReopened) out.push({...base, type: 'card.reopened'});
  const changes = changesOf(fields);
  if (changes.length) out.push({...base, type: 'card.updated', changes});
  return out;
}
