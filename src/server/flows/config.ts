import {hasUnstorableChars, UNSTORABLE_MESSAGE, type FieldError} from '../validation';

/**
 * The shape of a Flow's `config` (docs/product/flows-api.md, docs/product/features/flows-expansion.md) and its PURE
 * validation: no database here. The route checks that referenced lanes, labels, people, fields and boards belong
 * where they should; the engine re-checks at run time.
 */

/** Triggers fired by a card change, run by `runFlows` after the change commits. */
export const EVENT_KINDS = [
  'card_created',
  'card_moved',
  'card_completed',
  'label_added',
  'member_added',
  'comment_posted',
  'due_set',
  'checklist_done',
  'card_archived',
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const TRIGGER_KINDS = [...EVENT_KINDS, 'daily_due', 'card_button', 'board_button', 'schedule'] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];
/** Triggers that run over many cards of a scope (a sweep): a board button and a schedule. */
export const SWEEP_KINDS = ['board_button', 'schedule'] as const;

export type Trigger =
  | {kind: 'card_created'; laneId: number | null}
  | {kind: 'card_moved'; laneId: number}
  | {kind: 'daily_due'; dueInDays: number; laneId: number | null}
  | {kind: 'card_completed' | 'comment_posted' | 'due_set' | 'checklist_done' | 'card_archived' | 'card_button'; laneId?: null}
  | {kind: 'label_added'; labelId: number | null; laneId?: null}
  | {kind: 'member_added'; userId: number | null; laneId?: null}
  | {kind: 'board_button'; laneId: number | null}
  | {kind: 'schedule'; every: 'week' | 'month'; day: number; hour: number; laneId: number | null};

export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export type Condition =
  | {type: 'label'; labelId: number; has: boolean}
  /** `userId` null: assigned to anyone (has) / to no one (!has). */
  | {type: 'member'; userId: number | null; has: boolean}
  | {type: 'priority'; priority: Priority; is: boolean}
  | {type: 'due'; when: 'none' | 'overdue' | 'within'; days: number | null}
  | {type: 'done'; done: boolean};
export type Conditions = Condition[];

export type FlowAction =
  | {type: 'assign'; userId: number}
  | {type: 'add_label'; labelId: number}
  | {type: 'move'; laneId: number}
  | {type: 'comment'; body: string}
  | {type: 'notify'; target: 'assignees' | 'user'; userId: number | null}
  | {type: 'remove_label'; labelId: number}
  /** `userId` null: everyone assigned. */
  | {type: 'unassign'; userId: number | null}
  /** `days` null clears the due date; `hour` (UTC) also sets the due time. */
  | {type: 'set_due'; days: number | null; hour: number | null}
  | {type: 'set_priority'; priority: Priority}
  | {type: 'complete'; done: boolean}
  | {type: 'archive'}
  | {type: 'add_checklist'; title: string; items: string[]}
  /** `value` null clears; otherwise text, number, boolean or an option id, by the field's type. */
  | {type: 'set_field'; fieldId: number; value: string | number | boolean | null}
  | {type: 'move_board'; boardId: number; laneId: number}
  | {type: 'email'; to: 'assignees' | 'watchers' | 'user'; userId: number | null; subject: string; body: string};
export type ActionType = FlowAction['type'];
export const ACTION_TYPES: readonly ActionType[] = [
  'assign', 'add_label', 'move', 'comment', 'notify', 'remove_label', 'unassign', 'set_due', 'set_priority', 'complete', 'archive', 'add_checklist', 'set_field', 'move_board', 'email',
];

export type FlowConfig = {trigger: Trigger; conditions: Conditions; actions: FlowAction[]};

export const MAX_ACTIONS = 5;
export const MAX_CONDITIONS = 3;
export const MAX_DUE_DAYS = 30;
export const MAX_SET_DUE_DAYS = 365;
export const MAX_COMMENT = 500;
export const MAX_NAME = 80;
export const MAX_FLOWS_PER_BOARD = 30;
/** Card buttons and board buttons a board holds, each (inside the 30 flows). */
export const MAX_BUTTONS = 10;
export const MAX_CHECKLIST_TITLE = 100;
export const MAX_CHECKLIST_ITEMS = 10;
export const MAX_CHECKLIST_ITEM = 300;
export const MAX_FIELD_TEXT = 200;
export const MAX_EMAIL_SUBJECT = 100;
export const MAX_EMAIL_BODY = 1000;
/** Actions a "card archived" flow may take: an archived card takes no other change. */
export const ARCHIVED_ACTIONS: readonly ActionType[] = ['notify', 'email'];
/** Problem codes a listed flow may carry; each has a `flows.problem.<code>` message in every locale. */
export const FLOW_PROBLEMS = ['lane_gone', 'label_gone', 'user_gone', 'field_gone', 'board_gone', 'invalid_config'] as const;
export type FlowProblem = (typeof FLOW_PROBLEMS)[number];

export type Errors = Record<string, FieldError>;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 2_147_483_647;
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const bad = (errors: Errors, field: string, code: string, message: string): null => {
  errors[field] ??= {code, message};
  return null;
};

export function parseName(v: unknown, errors: Errors): string | null {
  if (typeof v !== 'string' || !v.trim()) return bad(errors, 'name', 'required', 'Give the flow a name.');
  if (hasUnstorableChars(v)) return bad(errors, 'name', 'invalid', UNSTORABLE_MESSAGE);
  const name = v.trim();
  if (name.length > MAX_NAME) return bad(errors, 'name', 'too_long', `Use at most ${MAX_NAME} characters.`);
  return name;
}

/** An optional id: undefined/null = none, else a valid id (or an error on `field`). `undefined` return = error. */
function optionalId(v: unknown, field: string, errors: Errors, message: string): number | null | undefined {
  if (v === undefined || v === null) return null;
  if (!isId(v)) {
    bad(errors, field, 'invalid', message);
    return undefined;
  }
  return v;
}

/** Plain text of 1..max characters (trimmed), or an error on `field`. */
function text(v: unknown, field: string, max: number, errors: Errors, what: string): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return bad(errors, field, 'required', `Write the ${what}.`);
  if (hasUnstorableChars(s)) return bad(errors, field, 'invalid', UNSTORABLE_MESSAGE);
  if (s.length > max) return bad(errors, field, 'too_long', `Use at most ${max} characters.`);
  return s;
}

export function parseTrigger(v: unknown, errors: Errors): Trigger | null {
  const t = obj(v);
  if (!t || !TRIGGER_KINDS.includes(t.kind as TriggerKind)) return bad(errors, 'trigger', 'invalid', 'Pick when the flow runs.');
  const kind = t.kind as TriggerKind;
  const lane = () => optionalId(t.laneId, 'trigger.laneId', errors, 'Pick a list.');
  switch (kind) {
    case 'card_moved':
      if (!isId(t.laneId)) return bad(errors, 'trigger.laneId', 'required', 'Pick the list a card moves into.');
      return {kind, laneId: t.laneId};
    case 'card_created':
    case 'board_button': {
      const laneId = lane();
      return laneId === undefined ? null : {kind, laneId};
    }
    case 'daily_due': {
      const days = t.dueInDays;
      if (!isInt(days, 0, MAX_DUE_DAYS)) return bad(errors, 'trigger.dueInDays', 'out_of_range', `Use a whole number from 0 to ${MAX_DUE_DAYS}.`);
      const laneId = lane();
      return laneId === undefined ? null : {kind, dueInDays: days, laneId};
    }
    case 'label_added': {
      const labelId = optionalId(t.labelId, 'trigger.labelId', errors, 'Pick a label.');
      return labelId === undefined ? null : {kind, labelId};
    }
    case 'member_added': {
      const userId = optionalId(t.userId, 'trigger.userId', errors, 'Pick a person.');
      return userId === undefined ? null : {kind, userId};
    }
    case 'schedule': {
      if (t.every !== 'week' && t.every !== 'month') return bad(errors, 'trigger.every', 'invalid', 'Pick every week or every month.');
      const max = t.every === 'week' ? 7 : 28;
      if (!isInt(t.day, 1, max)) return bad(errors, 'trigger.day', 'out_of_range', t.every === 'week' ? 'Pick a day of the week.' : 'Use a day from 1 to 28.');
      if (!isInt(t.hour, 0, 23)) return bad(errors, 'trigger.hour', 'out_of_range', 'Use an hour from 0 to 23.');
      const laneId = lane();
      return laneId === undefined ? null : {kind, every: t.every, day: t.day, hour: t.hour, laneId};
    }
    default:
      return {kind};
  }
}

/**
 * Conditions: a list of 0..3 (all must match). The first shape (`{labelId}`, before item 11) still reads, as "has the
 * label"; `null`/missing is none.
 */
export function parseConditions(v: unknown, errors: Errors): Conditions {
  if (v === undefined || v === null) return [];
  const legacy = obj(v);
  if (legacy) {
    if (legacy.labelId === undefined || legacy.labelId === null) return [];
    if (!isId(legacy.labelId)) {
      bad(errors, 'conditions.labelId', 'invalid', 'Pick a label.');
      return [];
    }
    return [{type: 'label', labelId: legacy.labelId, has: true}];
  }
  if (!Array.isArray(v) || v.length > MAX_CONDITIONS) {
    bad(errors, 'conditions', 'out_of_range', `Add at most ${MAX_CONDITIONS} conditions.`);
    return [];
  }
  const out: Condition[] = [];
  v.forEach((raw, i) => {
    const c = obj(raw);
    const f = (name: string) => `conditions.${i}.${name}`;
    if (!c) return void bad(errors, `conditions.${i}`, 'invalid', 'Pick a condition.');
    const flag = (name: string): boolean | null => (typeof c[name] === 'boolean' ? (c[name] as boolean) : (bad(errors, f(name), 'invalid', 'Use true or false.'), null));
    switch (c.type) {
      case 'label': {
        if (!isId(c.labelId)) return void bad(errors, f('labelId'), 'required', 'Pick a label.');
        const has = flag('has');
        if (has !== null) out.push({type: 'label', labelId: c.labelId, has});
        return;
      }
      case 'member': {
        const userId = optionalId(c.userId, f('userId'), errors, 'Pick a person.');
        const has = flag('has');
        if (userId !== undefined && has !== null) out.push({type: 'member', userId, has});
        return;
      }
      case 'priority': {
        if (!PRIORITIES.includes(c.priority as Priority)) return void bad(errors, f('priority'), 'required', 'Pick a priority.');
        const is = flag('is');
        if (is !== null) out.push({type: 'priority', priority: c.priority as Priority, is});
        return;
      }
      case 'due': {
        if (c.when === 'none' || c.when === 'overdue') return void out.push({type: 'due', when: c.when, days: null});
        if (c.when !== 'within') return void bad(errors, f('when'), 'invalid', 'Pick a due date condition.');
        if (!isInt(c.days, 0, MAX_DUE_DAYS)) return void bad(errors, f('days'), 'out_of_range', `Use a whole number from 0 to ${MAX_DUE_DAYS}.`);
        return void out.push({type: 'due', when: 'within', days: c.days});
      }
      case 'done': {
        const done = flag('done');
        if (done !== null) out.push({type: 'done', done});
        return;
      }
      default:
        return void bad(errors, `conditions.${i}`, 'invalid', 'Pick a condition.');
    }
  });
  return out.length === v.length ? out : [];
}

function parseFieldValue(v: unknown): string | number | boolean | null | undefined {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) && Math.abs(v) <= 1e12 ? v : undefined;
  if (typeof v === 'string') {
    const s = v.trim();
    if (!s) return null;
    return s.length <= MAX_FIELD_TEXT && !hasUnstorableChars(s) ? s : undefined;
  }
  return undefined;
}

export function parseActions(v: unknown, errors: Errors): FlowAction[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_ACTIONS) {
    return bad(errors, 'actions', 'out_of_range', `Add 1 to ${MAX_ACTIONS} actions.`);
  }
  const out: FlowAction[] = [];
  v.forEach((raw, i) => {
    const a = obj(raw);
    const f = (name: string) => `actions.${i}.${name}`;
    if (!a) return void bad(errors, `actions.${i}`, 'invalid', 'Pick what to do.');
    switch (a.type) {
      case 'assign':
        if (!isId(a.userId)) return void bad(errors, f('userId'), 'required', 'Pick a person.');
        return void out.push({type: 'assign', userId: a.userId});
      case 'add_label':
      case 'remove_label':
        if (!isId(a.labelId)) return void bad(errors, f('labelId'), 'required', 'Pick a label.');
        return void out.push({type: a.type, labelId: a.labelId});
      case 'move':
        if (!isId(a.laneId)) return void bad(errors, f('laneId'), 'required', 'Pick a list.');
        return void out.push({type: 'move', laneId: a.laneId});
      case 'comment': {
        const body = text(a.body, f('body'), MAX_COMMENT, errors, 'comment');
        return void (body && out.push({type: 'comment', body}));
      }
      case 'notify': {
        if (a.target !== 'assignees' && a.target !== 'user') return void bad(errors, f('target'), 'invalid', 'Pick who to notify.');
        if (a.target === 'user') {
          if (!isId(a.userId)) return void bad(errors, f('userId'), 'required', 'Pick a person.');
          return void out.push({type: 'notify', target: 'user', userId: a.userId});
        }
        return void out.push({type: 'notify', target: 'assignees', userId: null});
      }
      case 'unassign': {
        const userId = optionalId(a.userId, f('userId'), errors, 'Pick a person.');
        return void (userId !== undefined && out.push({type: 'unassign', userId}));
      }
      case 'set_due': {
        if (a.days === null || a.days === undefined) return void out.push({type: 'set_due', days: null, hour: null});
        if (!isInt(a.days, 0, MAX_SET_DUE_DAYS)) return void bad(errors, f('days'), 'out_of_range', `Use a whole number from 0 to ${MAX_SET_DUE_DAYS}.`);
        if (a.hour !== null && a.hour !== undefined && !isInt(a.hour, 0, 23)) return void bad(errors, f('hour'), 'out_of_range', 'Use an hour from 0 to 23.');
        return void out.push({type: 'set_due', days: a.days, hour: (a.hour as number | null | undefined) ?? null});
      }
      case 'set_priority':
        if (!PRIORITIES.includes(a.priority as Priority)) return void bad(errors, f('priority'), 'required', 'Pick a priority.');
        return void out.push({type: 'set_priority', priority: a.priority as Priority});
      case 'complete':
        if (typeof a.done !== 'boolean') return void bad(errors, f('done'), 'invalid', 'Pick done or not done.');
        return void out.push({type: 'complete', done: a.done});
      case 'archive':
        return void out.push({type: 'archive'});
      case 'add_checklist': {
        const title = text(a.title, f('title'), MAX_CHECKLIST_TITLE, errors, 'checklist title');
        const rawItems = a.items === undefined || a.items === null ? [] : a.items;
        if (!Array.isArray(rawItems) || rawItems.length > MAX_CHECKLIST_ITEMS) return void bad(errors, f('items'), 'out_of_range', `Add at most ${MAX_CHECKLIST_ITEMS} items.`);
        const items: string[] = [];
        for (const item of rawItems) {
          const s = text(item, f('items'), MAX_CHECKLIST_ITEM, errors, 'item');
          if (!s) return;
          items.push(s);
        }
        return void (title && out.push({type: 'add_checklist', title, items}));
      }
      case 'set_field': {
        if (!isId(a.fieldId)) return void bad(errors, f('fieldId'), 'required', 'Pick a field.');
        const value = parseFieldValue(a.value);
        if (value === undefined) return void bad(errors, f('value'), 'invalid', 'This value is not valid.');
        return void out.push({type: 'set_field', fieldId: a.fieldId, value});
      }
      case 'move_board':
        if (!isId(a.boardId)) return void bad(errors, f('boardId'), 'required', 'Pick a board.');
        if (!isId(a.laneId)) return void bad(errors, f('laneId'), 'required', 'Pick a list.');
        return void out.push({type: 'move_board', boardId: a.boardId, laneId: a.laneId});
      case 'email': {
        if (a.to !== 'assignees' && a.to !== 'watchers' && a.to !== 'user') return void bad(errors, f('to'), 'invalid', 'Pick who gets the email.');
        let userId: number | null = null;
        if (a.to === 'user') {
          if (!isId(a.userId)) return void bad(errors, f('userId'), 'required', 'Pick a person.');
          userId = a.userId;
        }
        const subject = text(a.subject, f('subject'), MAX_EMAIL_SUBJECT, errors, 'subject');
        const body = text(a.body, f('body'), MAX_EMAIL_BODY, errors, 'message');
        if (subject && /[\r\n]/.test(subject)) return void bad(errors, f('subject'), 'invalid', 'Keep the subject on one line.');
        return void (subject && body && out.push({type: 'email', to: a.to, userId, subject, body}));
      }
      default:
        return void bad(errors, `actions.${i}`, 'invalid', 'Pick what to do.');
    }
  });
  return out.length === v.length ? out : null;
}

/** A card_moved flow into lane X that moves the card to X again: the engine would skip it, so it is refused up front. */
export function selfLoop(trigger: Trigger, actions: readonly FlowAction[]): boolean {
  return trigger.kind === 'card_moved' && actions.some(a => a.type === 'move' && a.laneId === trigger.laneId);
}

/** Rules across trigger and actions (pure): field errors, empty when fine. */
export function crossRules(config: FlowConfig): Errors {
  const errors: Errors = {};
  if (selfLoop(config.trigger, config.actions)) {
    const i = config.actions.findIndex(a => a.type === 'move' && config.trigger.laneId === a.laneId);
    errors[`actions.${i}.laneId`] = {code: 'invalid', message: 'This flow would move the card back into the list that started it. Pick another list.'};
  }
  if (config.trigger.kind === 'card_archived') {
    config.actions.forEach((a, i) => {
      if (!ARCHIVED_ACTIONS.includes(a.type)) errors[`actions.${i}`] ??= {code: 'invalid', message: 'When a card is archived, a flow can only notify or email.'};
    });
  }
  return errors;
}

export type Refs = {laneIds: number[]; labelIds: number[]; userIds: number[]; fieldIds: number[]; boards: {boardId: number; laneId: number}[]};

/** Every lane, label, person, field and other board a config names (the route proves each belongs where it should). */
export function references(config: FlowConfig): Refs {
  const lanes = new Set<number>();
  const labels = new Set<number>();
  const users = new Set<number>();
  const fields = new Set<number>();
  const boards: Refs['boards'] = [];
  const t = config.trigger;
  if (t.laneId) lanes.add(t.laneId);
  if (t.kind === 'label_added' && t.labelId) labels.add(t.labelId);
  if (t.kind === 'member_added' && t.userId) users.add(t.userId);
  for (const c of config.conditions) {
    if (c.type === 'label') labels.add(c.labelId);
    else if (c.type === 'member' && c.userId) users.add(c.userId);
  }
  for (const a of config.actions) {
    if (a.type === 'move') lanes.add(a.laneId);
    else if (a.type === 'add_label' || a.type === 'remove_label') labels.add(a.labelId);
    else if (a.type === 'assign') users.add(a.userId);
    else if ((a.type === 'notify' || a.type === 'unassign' || a.type === 'email') && a.userId) users.add(a.userId);
    else if (a.type === 'set_field') fields.add(a.fieldId);
    else if (a.type === 'move_board') boards.push({boardId: a.boardId, laneId: a.laneId});
  }
  return {laneIds: [...lanes], labelIds: [...labels], userIds: [...users], fieldIds: [...fields], boards};
}

/** Re-reads a stored `config` (Json, never trusted): the parsed config, or null when it does not parse. */
export function readConfig(raw: unknown): FlowConfig | null {
  const r = obj(raw);
  if (!r) return null;
  const errors: Errors = {};
  const trigger = parseTrigger(r.trigger, errors);
  const conditions = parseConditions(r.conditions, errors);
  const actions = parseActions(r.actions, errors);
  if (!trigger || !actions || Object.keys(errors).length) return null;
  return {trigger, conditions, actions};
}

/** Field types a `set_field` action can set (routes/flows.ts; a template's flows too, board-template.ts). */
export const SETTABLE_FIELD_TYPES: readonly string[] = ['text', 'number', 'checkbox', 'dropdown'];
