import type {CardT, LaneT} from '../api';
import type {BulkAction} from './actions';

/**
 * Pure rules of the board's swimlanes (docs/product/features/swimlanes.md; tests/swimlanes.test.ts): the rows, what a
 * drop into another row sends, where a drop lands, the drag ids and the stored choice. No React, no network.
 */

export const GROUP_BYS = ['none', 'assignee', 'label', 'priority'] as const;
export type GroupBy = (typeof GROUP_BYS)[number];
export type Grouping = Exclude<GroupBy, 'none'>;
export const isGroupBy = (value: unknown): value is GroupBy => (GROUP_BYS as readonly unknown[]).includes(value);

/** Kept per user per board on this device, with the "hide empty rows" switch: `assignee`, `label:hide`… */
export const groupByStorageKey = (userId: number | null, boardId: number) => `lanefold.boardGroupBy.${userId ?? 0}.${boardId}`;
export function readGroupChoice(raw: string | null): {by: GroupBy; hideEmpty: boolean} {
  const [by, flag] = (raw ?? '').split(':');
  return {by: isGroupBy(by) ? by : 'none', hideEmpty: flag === 'hide'};
}
export const writeGroupChoice = (by: GroupBy, hideEmpty: boolean) => `${by}${hideEmpty ? ':hide' : ''}`;

export const PRIORITY_ROWS = ['urgent', 'high', 'medium', 'low', 'none'] as const;
type Priority = (typeof PRIORITY_ROWS)[number];

/** The row a value is: `m:<userId>`, `l:<labelId>`, `p:<priority>`, or `none` (no one / no label). */
export type RowKey = string;

export type SwimRow = {
  key: RowKey;
  kind: Grouping;
  /** A person's or a label's name; null for priorities and the "none" row (the UI words those). */
  name: string | null;
  colorHex: string | null;
  /** Every lane of the board, in order, each holding only this row's cards. */
  lanes: LaneT[];
  cardCount: number;
};

/** People and labels that get a row even with no card (drop targets). */
export type RowTargets = {people: {id: number; name: string}[]; labels: {id: number; name: string; colorHex: string}[]};

const normalPriority = (p: string | null | undefined): Priority => (PRIORITY_ROWS as readonly string[]).includes(p ?? '') ? (p as Priority) : 'none';

/** The rows a card is in. Two people (labels) → two rows; none → the "none" row. */
export function rowKeysOf(card: CardT, by: Grouping): RowKey[] {
  if (by === 'priority') return [`p:${normalPriority(card.priority)}`];
  const keys = by === 'assignee' ? (card.members ?? []).map(m => `m:${m.id}`) : (card.labels ?? []).map(l => `l:${l.id}`);
  return keys.length ? [...new Set(keys)] : ['none'];
}

/**
 * The board as rows. Every row keeps every lane (so columns line up), holding only that row's cards. `match` (the board
 * filter) applies first. With `hideEmpty` off, the targets' people, labels and every priority get a row even when empty.
 * Order: priorities from Urgent down; people and labels by name, "none" last.
 */
export function buildSwimRows(lanes: LaneT[], by: Grouping, opts: {match?: ((card: CardT) => boolean) | null; targets?: RowTargets; hideEmpty?: boolean} = {}): SwimRow[] {
  const {match = null, targets = {people: [], labels: []}, hideEmpty = false} = opts;
  const meta = new Map<RowKey, {name: string | null; colorHex: string | null}>();
  const buckets = new Map<RowKey, Map<number, CardT[]>>();
  const ensure = (key: RowKey, name: string | null, colorHex: string | null) => {
    if (!meta.has(key)) meta.set(key, {name, colorHex});
    if (!buckets.has(key)) buckets.set(key, new Map());
  };
  for (const lane of lanes) {
    for (const card of lane.cards) {
      if (match && !match(card)) continue;
      for (const key of rowKeysOf(card, by)) {
        const member = key.startsWith('m:') ? card.members?.find(m => `m:${m.id}` === key) : undefined;
        const label = key.startsWith('l:') ? card.labels?.find(l => `l:${l.id}` === key) : undefined;
        ensure(key, member?.name ?? label?.name ?? null, label?.colorHex ?? null);
        const perLane = buckets.get(key)!;
        perLane.set(lane.id, [...(perLane.get(lane.id) ?? []), card]);
      }
    }
  }
  if (!hideEmpty) {
    if (by === 'priority') for (const p of PRIORITY_ROWS) ensure(`p:${p}`, null, null);
    if (by === 'assignee') for (const p of targets.people) ensure(`m:${p.id}`, p.name, null);
    if (by === 'label') for (const l of targets.labels) ensure(`l:${l.id}`, l.name, l.colorHex);
    if (by !== 'priority') ensure('none', null, null);
  }
  const keys = [...buckets.keys()].sort((a, b) => {
    if (by === 'priority') return PRIORITY_ROWS.indexOf(a.slice(2) as Priority) - PRIORITY_ROWS.indexOf(b.slice(2) as Priority);
    const last = (k: RowKey) => (k === 'none' ? 1 : 0);
    return last(a) - last(b) || (meta.get(a)!.name ?? '').localeCompare(meta.get(b)!.name ?? '') || a.localeCompare(b);
  });
  return keys.map(key => {
    const perLane = buckets.get(key)!;
    const rowLanes = lanes.map(lane => ({...lane, cards: perLane.get(lane.id) ?? []}));
    return {key, kind: by, ...meta.get(key)!, lanes: rowLanes, cardCount: rowLanes.reduce((n, l) => n + l.cards.length, 0)};
  });
}

/**
 * What a drop from row `from` to row `to` sends for `card`, in order (each one `POST /boards/:id/cards/bulk` for this
 * card). Empty: nothing changes (same row, or a value the card already has).
 */
export function rowChange(by: Grouping, from: RowKey, to: RowKey, card: CardT): BulkAction[] {
  if (from === to) return [];
  if (by === 'priority') {
    const p = to.startsWith('p:') ? normalPriority(to.slice(2)) : 'none';
    return normalPriority(card.priority) === p ? [] : [{action: 'set_priority', priority: p}];
  }
  const ids = by === 'assignee' ? (card.members ?? []).map(m => m.id) : (card.labels ?? []).map(l => l.id);
  const idOfKey = (key: RowKey) => (key === 'none' ? null : Number(key.slice(2)));
  const add = (id: number): BulkAction => (by === 'assignee' ? {action: 'assign', userId: id} : {action: 'label_add', labelId: id});
  const remove = (id: number): BulkAction => (by === 'assignee' ? {action: 'unassign', userId: id} : {action: 'label_remove', labelId: id});
  const fromId = idOfKey(from);
  const toId = idOfKey(to);
  // To "no one" / "no label": the card is left with none.
  if (toId === null) return ids.map(remove);
  const steps: BulkAction[] = [];
  if (!ids.includes(toId)) steps.push(add(toId));
  if (fromId !== null && ids.includes(fromId)) steps.push(remove(fromId));
  return steps;
}

/** The card as it will be once `rowChange` is done (the optimistic picture; the board's sync confirms it). */
export function applyRowChange(card: CardT, steps: readonly BulkAction[], names: {people: Map<number, string>; labels: Map<number, {name: string; colorHex: string}>}): CardT {
  let next = card;
  for (const step of steps) {
    if (step.action === 'set_priority') next = {...next, priority: step.priority};
    if (step.action === 'assign' && !(next.members ?? []).some(m => m.id === step.userId)) next = {...next, members: [...(next.members ?? []), {id: step.userId, name: names.people.get(step.userId) ?? ''}]};
    if (step.action === 'unassign') next = {...next, members: (next.members ?? []).filter(m => m.id !== step.userId)};
    if (step.action === 'label_add' && !(next.labels ?? []).some(l => l.id === step.labelId)) {
      const label = names.labels.get(step.labelId);
      next = {...next, labels: [...(next.labels ?? []), {id: step.labelId, name: label?.name ?? '', colorHex: label?.colorHex ?? '#888888'}]};
    }
    if (step.action === 'label_remove') next = {...next, labels: (next.labels ?? []).filter(l => l.id !== step.labelId)};
  }
  return next;
}

/** A card's drag id carries its row (a card in two rows is two drag items); a cell is a row × lane drop target. */
export const cardDragId = (row: RowKey, cardId: number) => `sc|${row}|${cardId}`;
export const cellDropId = (row: RowKey, laneId: number) => `sl|${row}|${laneId}`;
export function parseDragId(id: string | number): {type: 'card' | 'cell'; row: RowKey; id: number} | null {
  const [tag, row, raw] = String(id).split('|');
  const n = Number(raw);
  if ((tag !== 'sc' && tag !== 'sl') || !row || !Number.isSafeInteger(n)) return null;
  return {type: tag === 'sc' ? 'card' : 'cell', row, id: n};
}

/**
 * Where in the WHOLE lane a card dropped into a cell goes: right after the cell card shown above the drop point, or
 * (dropped at the top) right after whatever sits before the cell's first card; an empty cell keeps the card where it is
 * in its own lane, and puts it last in another lane. Returns the card to follow (null = first), or `keep`.
 */
export function dropPlace(lane: LaneT, cellCards: readonly CardT[], cardId: number, index: number): {afterId: number | null} | 'keep' | 'last' {
  const others = cellCards.filter(c => c.id !== cardId);
  const full = lane.cards.filter(c => c.id !== cardId);
  if (others.length === 0) return lane.cards.some(c => c.id === cardId) ? 'keep' : 'last';
  const at = Math.max(0, Math.min(index, others.length));
  if (at > 0) return {afterId: others[at - 1]!.id};
  const firstAt = full.findIndex(c => c.id === others[0]!.id);
  return {afterId: firstAt > 0 ? full[firstAt - 1]!.id : null};
}
