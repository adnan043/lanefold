/**
 * Flows (board automations), pure logic: the wire types (docs/product/flows-api.md,
 * docs/product/features/flows-expansion.md), the editor's draft, the client rules (which mirror the server's
 * validation), and the conversion both ways. No React here.
 */

export type FlowTrigger =
  | {kind: 'card_created'; laneId?: number | null}
  | {kind: 'card_moved'; laneId: number}
  | {kind: 'daily_due'; dueInDays: number; laneId?: number | null}
  | {kind: 'card_completed' | 'comment_posted' | 'due_set' | 'checklist_done' | 'card_archived' | 'card_button'; laneId?: null}
  | {kind: 'label_added'; labelId: number | null; laneId?: null}
  | {kind: 'member_added'; userId: number | null; laneId?: null}
  | {kind: 'board_button'; laneId: number | null}
  | {kind: 'schedule'; every: 'week' | 'month'; day: number; hour: number; laneId: number | null};

export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export type FlowCondition =
  | {type: 'label'; labelId: number; has: boolean}
  | {type: 'member'; userId: number | null; has: boolean}
  | {type: 'priority'; priority: Priority; is: boolean}
  | {type: 'due'; when: 'none' | 'overdue' | 'within'; days: number | null}
  | {type: 'done'; done: boolean};

export type FlowAction =
  | {type: 'assign'; userId: number}
  | {type: 'add_label'; labelId: number}
  | {type: 'move'; laneId: number}
  | {type: 'comment'; body: string}
  | {type: 'notify'; target: 'assignees' | 'user'; userId?: number | null}
  | {type: 'remove_label'; labelId: number}
  | {type: 'unassign'; userId: number | null}
  | {type: 'set_due'; days: number | null; hour: number | null}
  | {type: 'set_priority'; priority: Priority}
  | {type: 'complete'; done: boolean}
  | {type: 'archive'}
  | {type: 'add_checklist'; title: string; items: string[]}
  | {type: 'set_field'; fieldId: number; value: string | number | boolean | null}
  | {type: 'move_board'; boardId: number; laneId: number}
  | {type: 'email'; to: 'assignees' | 'watchers' | 'user'; userId: number | null; subject: string; body: string};

export type FlowT = {
  id: number;
  boardId: number;
  name: string;
  enabled: boolean;
  trigger: FlowTrigger;
  conditions: FlowCondition[];
  actions: FlowAction[];
  createdAt: string;
  updatedAt: string;
  lastRunOn: string | null;
  problems: string[];
};

export type FieldOptionT = {id: number; name: string; colorHex: string};
export type FlowFieldT = {id: number; name: string; type: string; options: FieldOptionT[]};
export type FlowsAnswer = {
  items: FlowT[];
  limit: {runsPerMonth: number | null; runsUsed: number; boardMax: number; buttonsMax?: number};
  enabled: boolean;
  /** The editor's pick lists: the board's labels, and the fields a flow can set (text, number, checkbox, dropdown). */
  labels?: {id: number; name: string}[];
  fields?: FlowFieldT[];
};
export type FlowInput = {name: string; enabled?: boolean; trigger: FlowTrigger; conditions: FlowCondition[]; actions: FlowAction[]};
export type ButtonsAnswer = {card: {id: number; name: string}[]; board: {id: number; name: string; laneId: number | null}[]};
export type RunResult = {status: 'ok' | 'skipped' | 'failed' | 'limit'; reason: string | null; actionsDone: number};
export type RunRow = RunResult & {id: string; createdAt: string; hasCard: boolean; card: {id: number; title: string; number: number | null; boardId: number} | null};

export const TRIGGER_KINDS = [
  'card_created', 'card_moved', 'card_completed', 'label_added', 'member_added', 'comment_posted', 'due_set', 'checklist_done', 'card_archived',
  'daily_due', 'schedule', 'card_button', 'board_button',
] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];
export const ACTION_TYPES = [
  'assign', 'unassign', 'add_label', 'remove_label', 'move', 'move_board', 'comment', 'notify', 'email', 'set_due', 'set_priority', 'complete', 'archive', 'add_checklist', 'set_field',
] as const satisfies readonly FlowAction['type'][];
/** What a "card archived" flow may do (the server refuses the rest). */
export const ARCHIVED_ACTIONS: readonly FlowAction['type'][] = ['notify', 'email'];
export const CONDITION_TYPES = ['label', 'member', 'priority', 'due', 'done'] as const;
export const MAX_ACTIONS = 5;
export const MAX_CONDITIONS = 3;
export const NAME_MAX = 80;
export const COMMENT_MAX = 500;
export const DUE_DAYS_MAX = 30;
export const SET_DUE_DAYS_MAX = 365;
export const CHECKLIST_TITLE_MAX = 100;
export const CHECKLIST_ITEMS_MAX = 10;
export const CHECKLIST_ITEM_MAX = 300;
export const FIELD_TEXT_MAX = 200;
export const SUBJECT_MAX = 100;
export const BODY_MAX = 1000;

/** Triggers with a list to pick (required for card_moved, optional for the rest). */
export const LANE_TRIGGERS: readonly TriggerKind[] = ['card_created', 'card_moved', 'daily_due', 'board_button', 'schedule'];

/** An action as the form holds it: every field is a string (an empty one is "not chosen"). `key` is a stable React key. */
export type DraftAction = {
  key: number;
  type: FlowAction['type'];
  userId: string;
  labelId: string;
  laneId: string;
  boardId: string;
  body: string;
  subject: string;
  target: 'assignees' | 'user';
  to: 'assignees' | 'watchers' | 'user';
  days: string;
  hour: string;
  /** set_due: clear the due date instead of setting it. */
  clear: boolean;
  priority: Priority;
  done: boolean;
  title: string;
  /** add_checklist: one item per line. */
  items: string;
  fieldId: string;
  /** set_field: the value as typed (text, number), `true`/`false` (checkbox) or an option id (dropdown); '' clears. */
  value: string;
};
export type DraftCondition = {key: number; type: FlowCondition['type']; labelId: string; userId: string; positive: boolean; priority: Priority; when: 'none' | 'overdue' | 'within'; days: string};
export type Draft = {
  name: string;
  enabled: boolean;
  kind: TriggerKind;
  laneId: string;
  dueInDays: string;
  /** label_added / member_added: '' = any. */
  labelId: string;
  userId: string;
  every: 'week' | 'month';
  day: string;
  hour: string;
  conditions: DraftCondition[];
  actions: DraftAction[];
};

let nextKey = 1;
export const newAction = (type: FlowAction['type'] = 'assign'): DraftAction => ({
  key: nextKey++, type, userId: '', labelId: '', laneId: '', boardId: '', body: '', subject: '', target: 'assignees', to: 'assignees',
  days: '1', hour: '', clear: false, priority: 'high', done: true, title: '', items: '', fieldId: '', value: '',
});
export const newCondition = (type: FlowCondition['type'] = 'label'): DraftCondition => ({key: nextKey++, type, labelId: '', userId: '', positive: true, priority: 'high', when: 'overdue', days: '3'});

export const emptyDraft = (): Draft => ({
  name: '', enabled: true, kind: 'card_created', laneId: '', dueInDays: '1', labelId: '', userId: '', every: 'week', day: '1', hour: '9', conditions: [], actions: [newAction()],
});

const str = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

function draftCondition(c: FlowCondition): DraftCondition {
  const base = newCondition(c.type);
  switch (c.type) {
    case 'label':
      return {...base, labelId: String(c.labelId), positive: c.has};
    case 'member':
      return {...base, userId: str(c.userId), positive: c.has};
    case 'priority':
      return {...base, priority: c.priority, positive: c.is};
    case 'due':
      return {...base, when: c.when, days: c.days === null ? '3' : String(c.days)};
    default:
      return {...base, positive: c.done};
  }
}

function draftAction(a: FlowAction): DraftAction {
  const base = newAction(a.type);
  switch (a.type) {
    case 'assign':
      return {...base, userId: String(a.userId)};
    case 'unassign':
      return {...base, userId: str(a.userId)};
    case 'add_label':
    case 'remove_label':
      return {...base, labelId: String(a.labelId)};
    case 'move':
      return {...base, laneId: String(a.laneId)};
    case 'move_board':
      return {...base, boardId: String(a.boardId), laneId: String(a.laneId)};
    case 'comment':
      return {...base, body: a.body};
    case 'notify':
      return {...base, target: a.target, userId: str(a.userId)};
    case 'email':
      return {...base, to: a.to, userId: str(a.userId), subject: a.subject, body: a.body};
    case 'set_due':
      return {...base, clear: a.days === null, days: a.days === null ? '1' : String(a.days), hour: str(a.hour)};
    case 'set_priority':
      return {...base, priority: a.priority};
    case 'complete':
      return {...base, done: a.done};
    case 'add_checklist':
      return {...base, title: a.title, items: a.items.join('\n')};
    case 'set_field':
      return {...base, fieldId: String(a.fieldId), value: a.value === null ? '' : String(a.value)};
    default:
      return base;
  }
}

export function draftFromFlow(flow: FlowT): Draft {
  const t = flow.trigger;
  return {
    name: flow.name,
    enabled: flow.enabled,
    kind: t.kind,
    laneId: str(t.laneId),
    dueInDays: t.kind === 'daily_due' ? String(t.dueInDays) : '1',
    labelId: t.kind === 'label_added' ? str(t.labelId) : '',
    userId: t.kind === 'member_added' ? str(t.userId) : '',
    every: t.kind === 'schedule' ? t.every : 'week',
    day: t.kind === 'schedule' ? String(t.day) : '1',
    hour: t.kind === 'schedule' ? String(t.hour) : '9',
    conditions: (flow.conditions ?? []).map(draftCondition),
    actions: flow.actions.map(draftAction),
  };
}

export type ErrorCode = 'required' | 'too_long' | 'invalid' | 'out_of_range' | 'not_found' | 'loop' | 'too_many' | 'no_actions' | 'archived_only';
/** Field name (the server's: `name`, `trigger.laneId`, `conditions.0.labelId`, `actions`, `actions.0.userId`…) to a code. */
export type Errors = Record<string, ErrorCode>;

const isId = (value: string) => /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 2_147_483_647;
const isWhole = (value: string, min: number, max: number) => /^\d+$/.test(value.trim()) && Number(value) >= min && Number(value) <= max;
const lines = (text: string) => text.split('\n').map(l => l.trim()).filter(Boolean);
const textRule = (value: string, max: number): ErrorCode | null => (!value.trim() ? 'required' : value.trim().length > max ? 'too_long' : null);

/** Client rules; the same as the server's, so a form that passes here is accepted there. */
export function validateDraft(draft: Draft): Errors {
  const errors: Errors = {};
  const name = draft.name.trim();
  if (!name) errors.name = 'required';
  else if (name.length > NAME_MAX) errors.name = 'too_long';
  if (draft.kind === 'card_moved' && !isId(draft.laneId)) errors['trigger.laneId'] = 'required';
  if (draft.kind === 'daily_due') {
    const days = draft.dueInDays.trim();
    if (!days) errors['trigger.dueInDays'] = 'required';
    else if (!/^\d+$/.test(days)) errors['trigger.dueInDays'] = 'invalid';
    else if (Number(days) > DUE_DAYS_MAX) errors['trigger.dueInDays'] = 'out_of_range';
  }
  if (draft.kind === 'schedule') {
    if (!isWhole(draft.day, 1, draft.every === 'week' ? 7 : 28)) errors['trigger.day'] = 'out_of_range';
    if (!isWhole(draft.hour, 0, 23)) errors['trigger.hour'] = 'out_of_range';
  }
  if (draft.conditions.length > MAX_CONDITIONS) errors.conditions = 'too_many';
  draft.conditions.forEach((c, i) => {
    const at = (field: string) => `conditions.${i}.${field}`;
    if (c.type === 'label' && !isId(c.labelId)) errors[at('labelId')] = 'required';
    if (c.type === 'due' && c.when === 'within' && !isWhole(c.days, 0, DUE_DAYS_MAX)) errors[at('days')] = 'out_of_range';
  });
  if (draft.actions.length === 0) errors.actions = 'no_actions';
  else if (draft.actions.length > MAX_ACTIONS) errors.actions = 'too_many';
  draft.actions.forEach((a, i) => {
    const at = (field: string) => `actions.${i}.${field}`;
    if (draft.kind === 'card_archived' && !ARCHIVED_ACTIONS.includes(a.type)) errors[`actions.${i}.type`] = 'archived_only';
    switch (a.type) {
      case 'assign':
        if (!isId(a.userId)) errors[at('userId')] = 'required';
        break;
      case 'add_label':
      case 'remove_label':
        if (!isId(a.labelId)) errors[at('labelId')] = 'required';
        break;
      case 'move':
        if (!isId(a.laneId)) errors[at('laneId')] = 'required';
        // A flow into lane X that moves the card back to X would run forever.
        else if (draft.kind === 'card_moved' && a.laneId === draft.laneId) errors[at('laneId')] = 'loop';
        break;
      case 'move_board':
        if (!isId(a.boardId)) errors[at('boardId')] = 'required';
        else if (!isId(a.laneId)) errors[at('laneId')] = 'required';
        break;
      case 'comment': {
        const e = textRule(a.body, COMMENT_MAX);
        if (e) errors[at('body')] = e;
        break;
      }
      case 'notify':
        if (a.target === 'user' && !isId(a.userId)) errors[at('userId')] = 'required';
        break;
      case 'email': {
        if (a.to === 'user' && !isId(a.userId)) errors[at('userId')] = 'required';
        const s = textRule(a.subject, SUBJECT_MAX);
        if (s) errors[at('subject')] = s;
        const b = textRule(a.body, BODY_MAX);
        if (b) errors[at('body')] = b;
        break;
      }
      case 'set_due':
        if (!a.clear) {
          if (!isWhole(a.days, 0, SET_DUE_DAYS_MAX)) errors[at('days')] = 'out_of_range';
          if (a.hour.trim() && !isWhole(a.hour, 0, 23)) errors[at('hour')] = 'out_of_range';
        }
        break;
      case 'add_checklist': {
        const e = textRule(a.title, CHECKLIST_TITLE_MAX);
        if (e) errors[at('title')] = e;
        const items = lines(a.items);
        if (items.length > CHECKLIST_ITEMS_MAX) errors[at('items')] = 'too_many';
        else if (items.some(item => item.length > CHECKLIST_ITEM_MAX)) errors[at('items')] = 'too_long';
        break;
      }
      case 'set_field':
        if (!isId(a.fieldId)) errors[at('fieldId')] = 'required';
        else if (a.value.trim().length > FIELD_TEXT_MAX) errors[at('value')] = 'too_long';
        break;
    }
  });
  return errors;
}

/** A set_field value for the field's type ('' clears). `fieldType` unknown: sent as text. */
export function fieldValue(type: string | undefined, raw: string): string | number | boolean | null {
  const value = raw.trim();
  if (!value) return null;
  if (type === 'number') return Number.isFinite(Number(value)) ? Number(value) : value;
  if (type === 'checkbox') return value === 'true';
  if (type === 'dropdown') return isId(value) ? Number(value) : value;
  return value;
}

function conditionToInput(c: DraftCondition): FlowCondition {
  switch (c.type) {
    case 'label':
      return {type: 'label', labelId: Number(c.labelId), has: c.positive};
    case 'member':
      return {type: 'member', userId: isId(c.userId) ? Number(c.userId) : null, has: c.positive};
    case 'priority':
      return {type: 'priority', priority: c.priority, is: c.positive};
    case 'due':
      return {type: 'due', when: c.when, days: c.when === 'within' ? Number(c.days) : null};
    default:
      return {type: 'done', done: c.positive};
  }
}

function actionToInput(a: DraftAction, fieldTypes: ReadonlyMap<number, string>): FlowAction {
  switch (a.type) {
    case 'assign':
      return {type: 'assign', userId: Number(a.userId)};
    case 'unassign':
      return {type: 'unassign', userId: isId(a.userId) ? Number(a.userId) : null};
    case 'add_label':
    case 'remove_label':
      return {type: a.type, labelId: Number(a.labelId)};
    case 'move':
      return {type: 'move', laneId: Number(a.laneId)};
    case 'move_board':
      return {type: 'move_board', boardId: Number(a.boardId), laneId: Number(a.laneId)};
    case 'comment':
      return {type: 'comment', body: a.body.trim()};
    case 'notify':
      return a.target === 'user' ? {type: 'notify', target: 'user', userId: Number(a.userId)} : {type: 'notify', target: 'assignees'};
    case 'email':
      return {type: 'email', to: a.to, userId: a.to === 'user' ? Number(a.userId) : null, subject: a.subject.trim(), body: a.body.trim()};
    case 'set_due':
      return a.clear ? {type: 'set_due', days: null, hour: null} : {type: 'set_due', days: Number(a.days), hour: a.hour.trim() ? Number(a.hour) : null};
    case 'set_priority':
      return {type: 'set_priority', priority: a.priority};
    case 'complete':
      return {type: 'complete', done: a.done};
    case 'archive':
      return {type: 'archive'};
    case 'add_checklist':
      return {type: 'add_checklist', title: a.title.trim(), items: lines(a.items)};
    case 'set_field': {
      const id = Number(a.fieldId);
      return {type: 'set_field', fieldId: id, value: fieldValue(fieldTypes.get(id), a.value)};
    }
  }
}

/** The request body. Call only for a draft that passed `validateDraft`. */
export function draftToInput(draft: Draft, fieldTypes: ReadonlyMap<number, string> = new Map()): FlowInput {
  const lane = isId(draft.laneId) ? Number(draft.laneId) : null;
  let trigger: FlowTrigger;
  switch (draft.kind) {
    case 'card_moved':
      trigger = {kind: 'card_moved', laneId: lane ?? 0};
      break;
    case 'daily_due':
      trigger = {kind: 'daily_due', dueInDays: Number(draft.dueInDays), laneId: lane};
      break;
    case 'card_created':
    case 'board_button':
      trigger = {kind: draft.kind, laneId: lane};
      break;
    case 'label_added':
      trigger = {kind: 'label_added', labelId: isId(draft.labelId) ? Number(draft.labelId) : null};
      break;
    case 'member_added':
      trigger = {kind: 'member_added', userId: isId(draft.userId) ? Number(draft.userId) : null};
      break;
    case 'schedule':
      trigger = {kind: 'schedule', every: draft.every, day: Number(draft.day), hour: Number(draft.hour), laneId: lane};
      break;
    default:
      trigger = {kind: draft.kind};
  }
  return {
    name: draft.name.trim(),
    enabled: draft.enabled,
    trigger,
    conditions: draft.conditions.map(conditionToInput),
    actions: draft.actions.map(a => actionToInput(a, fieldTypes)),
  };
}

/** Server `fieldCodes` (`{'actions.1.laneId': 'not_found'}`) to our codes; unknown codes read as `invalid`. */
export function serverErrors(fieldCodes: Record<string, string> | undefined): Errors {
  const out: Errors = {};
  const known = new Set<string>(['required', 'too_long', 'invalid', 'out_of_range', 'not_found']);
  for (const [field, code] of Object.entries(fieldCodes ?? {})) out[field] = known.has(code) ? (code as ErrorCode) : 'invalid';
  return out;
}

const ACTION_FIELDS = ['type', 'userId', 'labelId', 'boardId', 'laneId', 'subject', 'body', 'days', 'hour', 'title', 'items', 'fieldId', 'value'];

/** The first field with an error, in screen order, for focusing. */
export function firstErrorField(draft: Draft, errors: Errors): string | null {
  const order = [
    'name', 'trigger', 'trigger.laneId', 'trigger.labelId', 'trigger.userId', 'trigger.dueInDays', 'trigger.every', 'trigger.day', 'trigger.hour',
    'conditions', ...draft.conditions.flatMap((_, i) => ['labelId', 'userId', 'priority', 'days'].map(f => `conditions.${i}.${f}`)),
    'actions', ...draft.actions.flatMap((_, i) => [`actions.${i}`, ...ACTION_FIELDS.map(f => `actions.${i}.${f}`)]),
  ];
  return order.find(field => errors[field]) ?? Object.keys(errors)[0] ?? null;
}

export function moveAction<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return list;
  const copy = list.slice();
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item!);
  return copy;
}

/** Ids a flow uses that are no longer in the lists (so the editor can still show them as "missing"). */
export function referencedIds(flow: FlowT) {
  const lanes = new Set<number>();
  const labels = new Set<number>();
  const users = new Set<number>();
  const t = flow.trigger;
  if (t.laneId) lanes.add(t.laneId);
  if (t.kind === 'label_added' && t.labelId) labels.add(t.labelId);
  if (t.kind === 'member_added' && t.userId) users.add(t.userId);
  for (const c of flow.conditions ?? []) {
    if (c.type === 'label') labels.add(c.labelId);
    if (c.type === 'member' && c.userId) users.add(c.userId);
  }
  for (const a of flow.actions) {
    if (a.type === 'move') lanes.add(a.laneId);
    if (a.type === 'add_label' || a.type === 'remove_label') labels.add(a.labelId);
    if ('userId' in a && a.userId) users.add(a.userId);
  }
  return {lanes, labels, users};
}

/** The toast for a card button's answer. */
export function runMessageKey(result: RunResult): 'flows.run.done' | 'flows.run.nothing' | 'flows.run.skipped' | 'flows.run.limit' | 'flows.run.failed' {
  if (result.status === 'limit') return 'flows.run.limit';
  if (result.status === 'failed') return 'flows.run.failed';
  if (result.status === 'skipped') return 'flows.run.skipped';
  return result.actionsDone > 0 ? 'flows.run.done' : 'flows.run.nothing';
}
