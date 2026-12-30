/**
 * The board activity feed's rows (docs/product/features/board-activity.md): what one `activity` row may tell a person
 * who can open the board. Pure, so the rules are tested without a database (tests/board-activity.test.ts).
 *
 * The query (routes/board-activity.ts) only joins names that belong to THIS board: a card, list, label or field of
 * another board never comes back, so a card that moved away is "a card" and a move from elsewhere names only our list.
 * This shaping then builds the answer field by field: never the raw `meta`, never an email, never a comment's text.
 */

export const BOARD_ACTIVITY_PAGE = 30;

/** One row as the query returns it (snake_case, every name already resolved or null). */
export type BoardActivityRow = {
  id: bigint | string;
  kind: string;
  created_at: Date;
  actor_name: string | null;
  flow_name: string | null;
  card_id: number | null;
  card_title: string | null;
  from_name: string | null;
  to_name: string | null;
  list_name: string | null;
  label_name: string | null;
  field_name: string | null;
  person_name: string | null;
  meta_name: string | null;
  meta_count: string | null;
  bulk_action: string | null;
  from_board: string | null;
  to_board: string | null;
};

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
  /** `board.from_template` rows only: the template's name as it was when the board was made. */
  template?: string | null;
};

const BULK_ACTIONS = new Set(['move', 'archive', 'restore', 'assign', 'unassign', 'label_add', 'label_remove', 'set_due', 'set_priority']);

const text = (v: string | null, max = 120) => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s.slice(0, max) : null;
};

/** One row into what the feed may show. `boardId`: the board being read, to tell a move away from a move in. */
export function shapeBoardActivity(row: BoardActivityRow, boardId: number): BoardActivityItem {
  const fromBoard = row.from_board === null ? null : Number(row.from_board);
  const toBoard = row.to_board === null ? null : Number(row.to_board);
  const crossBoard = fromBoard !== null && toBoard !== null && fromBoard !== toBoard;
  const count = row.meta_count !== null && /^\d{1,6}$/.test(row.meta_count) ? Number(row.meta_count) : null;
  // The list a list row is about: today's name when the list still exists, else the name the row kept (a new list).
  const list = row.kind.startsWith('lane.') ? (text(row.list_name, 80) ?? text(row.meta_name, 80)) : null;
  // A field row: today's name, else the one the row kept (a renamed or deleted field).
  const field = row.kind.startsWith('field.') ? (text(row.field_name, 40) ?? text(row.meta_name, 40)) : null;
  return {
    id: String(row.id),
    kind: row.kind,
    at: row.created_at.toISOString(),
    actor: text(row.actor_name),
    // A Flow acts with no person: its name, so the row says who did it.
    flow: row.actor_name === null ? text(row.flow_name, 60) : null,
    card: row.card_id !== null && row.card_title !== null ? {id: row.card_id, title: row.card_title} : null,
    from: crossBoard ? null : text(row.from_name, 80),
    to: crossBoard && toBoard !== boardId ? null : text(row.to_name, 80),
    list,
    label: row.kind.startsWith('label.') ? text(row.label_name, 40) : null,
    field,
    person: row.kind.startsWith('board.member_') ? text(row.person_name) : null,
    count: row.kind === 'cards.bulk' || row.kind === 'field.reordered' ? count : null,
    action: row.kind === 'cards.bulk' && row.bulk_action !== null && BULK_ACTIONS.has(row.bulk_action) ? row.bulk_action : null,
    away: crossBoard && fromBoard === boardId,
    here: crossBoard && toBoard === boardId,
    ...(row.kind === 'board.from_template' ? {template: text(row.meta_name, 80)} : {}),
  };
}
