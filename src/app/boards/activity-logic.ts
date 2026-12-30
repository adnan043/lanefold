/**
 * The board activity feed's sentences (docs/product/features/board-activity.md). Pure: which message key a row takes and
 * what goes into it; the panel only translates. The server already removed anything of another board, so a missing
 * name here means "gone" (a deleted card, list or label) and takes a generic word.
 */

/** One row as `GET /boards/:id/activity` answers it (src/server/board-activity.ts `BoardActivityItem`). */
export type BoardActivityItem = {
  id: string;
  kind: string;
  at: string;
  actor: string | null;
  flow: string | null;
  card: {id: number; title: string} | null;
  from: string | null;
  to: string | null;
  list: string | null;
  label: string | null;
  field: string | null;
  person: string | null;
  count: number | null;
  action: string | null;
  away: boolean;
  here: boolean;
  /** `board.from_template` rows only. */
  template?: string | null;
};

export type ActivityPage = {items: BoardActivityItem[]; next: string | null};

/** The parts of a sentence that are names: each is filled by the panel (a missing one becomes "a card", "a list"…). */
export type Slot = 'card' | 'list' | 'label' | 'field' | 'person';

export type Sentence = {key: string; slots: Slot[]; vars: {from?: string; to?: string; count?: number; template?: string}};

/** Card kinds whose sentence is "… the <part> of/on <card>": the family is the prefix after `card.`. */
const CARD_PARTS: [prefix: string, key: string][] = [
  ['card.label', 'ba.card.labels'],
  ['card.member', 'ba.card.members'],
  ['card.cover', 'ba.card.cover'],
  ['card.field', 'ba.card.field'],
  ['card.recurrence', 'ba.card.repeat'],
  ['card.template', 'ba.card.template'],
  ['card.link', 'ba.card.links'],
  ['card.mirror', 'ba.card.mirrors'],
  ['card.subcard', 'ba.card.subcards'],
];

const LIST_KEYS: Record<string, string> = {
  'lane.created': 'ba.list.created',
  'lane.updated': 'ba.list.updated',
  'lane.moved': 'ba.list.moved',
  'lane.archived': 'ba.list.archived',
  'lane.restored': 'ba.list.restored',
};

const BOARD_KEYS: Record<string, string> = {
  'board.created': 'ba.board.created',
  'board.updated': 'ba.board.updated',
  'board.archived': 'ba.board.archived',
  'board.restored': 'ba.board.restored',
  'board.exported': 'ba.board.exported',
  'board.import_started': 'ba.board.imported',
  'board.member_joined': 'ba.board.joined',
  'board.member_left': 'ba.board.left',
};

const BULK_KEYS: Record<string, string> = {move: 'ba.bulk.move', archive: 'ba.bulk.archive', restore: 'ba.bulk.restore'};

/** Which sentence a row takes, and which names and values go into it. */
export function activitySentence(item: BoardActivityItem): Sentence {
  const k = item.kind;
  const card = (key: string): Sentence => ({key, slots: ['card'], vars: {}});
  if (k === 'card.moved') {
    if (item.away) return card('ba.card.movedAway');
    if (item.here) return item.to ? {key: 'ba.card.movedHereTo', slots: ['card'], vars: {to: item.to}} : card('ba.card.movedHere');
    if (item.from && item.to) return {key: 'ba.card.movedFromTo', slots: ['card'], vars: {from: item.from, to: item.to}};
    if (item.to) return {key: 'ba.card.movedTo', slots: ['card'], vars: {to: item.to}};
    return card('ba.card.moved');
  }
  if (k === 'card.created') return card('ba.card.created');
  if (k === 'card.archived') return card('ba.card.archived');
  if (k === 'card.restored') return card('ba.card.restored');
  const part = CARD_PARTS.find(([prefix]) => k.startsWith(prefix));
  if (part) return card(part[1]);
  if (k.startsWith('card.')) return card('ba.card.updated');
  if (k.startsWith('checklist.')) return card('ba.checklist');
  if (k === 'comment.created') return card('ba.comment.created');
  if (k === 'comment.edited') return card('ba.comment.edited');
  if (k === 'comment.deleted') return card('ba.comment.deleted');
  if (k.startsWith('attachment.')) return card('ba.attachment');
  if (k === 'cards.bulk') {
    return {key: (item.action && BULK_KEYS[item.action]) || 'ba.bulk.other', slots: [], vars: {count: item.count ?? 0}};
  }
  if (LIST_KEYS[k]) return {key: LIST_KEYS[k]!, slots: ['list'], vars: {}};
  if (k === 'label.created') return {key: 'ba.label.created', slots: ['label'], vars: {}};
  if (k === 'label.updated') return {key: 'ba.label.updated', slots: ['label'], vars: {}};
  if (k === 'label.deleted') return {key: 'ba.label.deleted', slots: [], vars: {}};
  if (k === 'field.created') return {key: 'ba.field.created', slots: ['field'], vars: {}};
  if (k === 'field.renamed') return {key: 'ba.field.renamed', slots: ['field'], vars: {}};
  if (k === 'field.deleted') return {key: 'ba.field.deleted', slots: ['field'], vars: {}};
  if (k === 'field.reordered') return {key: 'ba.field.reordered', slots: [], vars: {}};
  if (k === 'board.member_added') return {key: 'ba.board.added', slots: ['person'], vars: {}};
  if (k === 'board.member_removed') return {key: 'ba.board.removed', slots: ['person'], vars: {}};
  if (k === 'board.from_template') return item.template ? {key: 'ba.board.fromTemplate', slots: [], vars: {template: item.template}} : {key: 'ba.board.created', slots: [], vars: {}};
  if (BOARD_KEYS[k]) return {key: BOARD_KEYS[k]!, slots: [], vars: {}};
  return {key: 'ba.other', slots: [], vars: {}};
}

/** A marker no name can hold: wraps each placeholder so the translated sentence can be split into text and names. */
export const MARK = '\u0001';

/**
 * A translated sentence whose names were passed as `MARK + slot + MARK`, back into parts: plain text, and the names in
 * order (the panel shows those in bold). Word order is the translation's, so this works in every language.
 */
export function splitMarked(text: string): {text: string; slot: string | null}[] {
  const out: {text: string; slot: string | null}[] = [];
  text.split(MARK).forEach((piece, i) => {
    if (piece === '') return;
    out.push(i % 2 === 1 ? {text: '', slot: piece} : {text: piece, slot: null});
  });
  return out;
}
