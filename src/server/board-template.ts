import {starterById} from '../content/templates';
import {isCoverColor} from '../lib/card-cover';
import {FIELD_VALUE_LIMITS, parseFieldUrl} from '../lib/field-values';
import {FIELD_LIMITS, FIELD_TYPES, OPTION_TYPES, type FieldType} from './field-shapes';
import {crossRules, MAX_BUTTONS, MAX_FLOWS_PER_BOARD, parseName, readConfig, type Condition, type FlowAction, type FlowConfig, type Trigger} from './flows/config';
import {hasUnstorableChars, HEX_RE, type FieldError} from './validation';

/**
 * Board templates with content (docs/product/features/board-templates.md): the payload's shape, its strict parser, the
 * pure build from a board's rows and the flow remapping. No database here: routes/board-templates.ts reads and writes,
 * board-template-create.ts makes a board from a parsed payload.
 *
 * A payload names nothing outside itself: lists, labels, fields, options and parent cards by POSITION (0-based; inside a
 * flow config position + 1, so the Flow parser's positive ids still apply). No person, email, comment, file, vote,
 * mirror, link or absolute date can be written in one: the parser has no place for them and refuses unknown keys.
 */

export const BOARD_TEMPLATE_LIMITS = {
  name: 80,
  description: 300,
  lists: 30,
  labels: 50,
  fields: FIELD_LIMITS.perBoard,
  options: FIELD_LIMITS.optionsPerField,
  cards: 300,
  flows: MAX_FLOWS_PER_BOARD,
  checklists: 20,
  items: 100,
  totalItems: 2000,
  picks: FIELD_VALUE_LIMITS.multiPerCard,
  subCards: 50,
  bytes: 512 * 1024,
  listName: 80,
  labelName: 40,
  fieldName: 40,
  title: 200,
  cardDescription: 20000,
  checklistTitle: 100,
  itemText: 300,
  fieldText: 200,
  wip: 999,
  /** Days after the board is created: a date further out (or further back) is not kept. */
  minDays: -365,
  maxDays: 3650,
} as const;
/** The parser's error code for a payload over `bytes` (a constant: routes compare with it). */
export const TOO_BIG = 'too_big';
/** Board templates a workspace keeps. */
export const MAX_BOARD_TEMPLATES = 30;

const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
type Priority = (typeof PRIORITIES)[number];
/** Field types a template's field value may carry (a person value never travels; a person field's definition does). */
const VALUE_TYPES: readonly FieldType[] = ['text', 'number', 'date', 'checkbox', 'dropdown', 'multi', 'url'];
/** Field types a flow's `set_field` may set (routes/flows.ts SETTABLE_FIELD_TYPES). */
const SETTABLE = ['text', 'number', 'checkbox', 'dropdown'];

export type TplList = {name: string; color: string | null; wipLimit: number | null};
export type TplLabel = {name: string; color: string};
export type TplField = {name: string; type: FieldType; options: {name: string; color: string}[]};
export type TplValue = {field: number; value: string | number | boolean | number[]};
export type TplCard = {
  list: number;
  title: string;
  description: string;
  labels: number[];
  priority: Priority;
  done: boolean;
  cover: string | null;
  parent: number | null;
  dueInDays: number | null;
  startInDays: number | null;
  checklists: {title: string; items: {text: string; done: boolean}[]}[];
  fields: TplValue[];
};
export type TplFlow = {name: string; enabled: boolean; config: FlowConfig};
export type BoardPayload = {
  kind: 'board';
  version: 2;
  description: string;
  lists: TplList[];
  labels: TplLabel[];
  fields: TplField[];
  cards: TplCard[];
  flows: TplFlow[];
};

type Result<T> = {ok: true; value: T} | {ok: false; error: FieldError};
const fail = (code: string, message: string): {ok: false; error: FieldError} => ({ok: false, error: {code, message}});
const L = BOARD_TEMPLATE_LIMITS;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const isIndex = (v: unknown, length: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < length;
const isDays = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= L.minDays && v <= L.maxDays;
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every(k => keys.includes(k));

/** Trimmed text of min..max characters with nothing unstorable, or null. */
function str(v: unknown, min: number, max: number): string | null {
  if (typeof v !== 'string' || hasUnstorableChars(v)) return null;
  const s = v.trim();
  return s.length >= min && s.length <= max ? s : null;
}
const hex = (v: unknown): string | null => (typeof v === 'string' && HEX_RE.test(v) ? v.toUpperCase() : null);

/** The size the payload takes stored: UTF-8 bytes of its JSON. */
export const payloadBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value) ?? '').length;

/**
 * A board template payload, strictly: version 2 in full, or version 1 (lane names only) read as version 2 with only
 * lists. Known keys only, every text and number in range, every reference inside the payload, the caps held. Used on
 * save AND on every use: a stored payload is never trusted.
 */
export function parseBoardPayload(value: unknown): Result<BoardPayload> {
  const v = obj(value);
  if (!v) return fail('invalid', 'Send the template as an object.');
  if (payloadBytes(v) > L.bytes) return fail(TOO_BIG, `A board template is at most ${L.bytes / 1024} KB.`);
  if (v.version === undefined || v.version === 1) return parseV1(v);
  if (v.kind !== 'board' || v.version !== 2) return fail('invalid', 'This template is from a version Lanefold does not know.');
  if (!onlyKeys(v, ['kind', 'version', 'description', 'lists', 'labels', 'fields', 'cards', 'flows'])) return fail('invalid', 'That template has fields Lanefold does not know.');

  const description = v.description === undefined ? '' : str(v.description, 0, L.description);
  if (description === null) return fail('invalid', `A description has up to ${L.description} characters.`);

  const lists = parseLists(v.lists ?? []);
  if (!lists.ok) return lists;
  const labels = parseLabels(v.labels ?? []);
  if (!labels.ok) return labels;
  const fields = parseFields(v.fields ?? []);
  if (!fields.ok) return fields;
  const cards = parseCards(v.cards ?? [], lists.value.length, labels.value.length, fields.value);
  if (!cards.ok) return cards;
  const flows = parseFlows(v.flows ?? [], {lists: lists.value.length, labels: labels.value.length, fields: fields.value});
  if (!flows.ok) return flows;
  return {ok: true, value: {kind: 'board', version: 2, description, lists: lists.value, labels: labels.value, fields: fields.value, cards: cards.value, flows: flows.value}};
}

/** Version 1: `{lanes: string[]}` (optionally `kind: 'board'`, `version: 1`). */
function parseV1(v: Record<string, unknown>): Result<BoardPayload> {
  if (!onlyKeys(v, ['kind', 'version', 'lanes'])) return fail('invalid', 'That template has fields Lanefold does not know.');
  if (v.kind !== undefined && v.kind !== 'board') return fail('invalid', 'That is not a board template.');
  const raw = v.lanes ?? [];
  if (!Array.isArray(raw) || raw.length > L.lists) return fail('too_many', `A template holds up to ${L.lists} lists.`);
  const lists: TplList[] = [];
  for (const name of raw) {
    const n = str(name, 1, L.listName);
    if (n === null) return fail('invalid', `A list name has 1 to ${L.listName} characters.`);
    lists.push({name: n, color: null, wipLimit: null});
  }
  return {ok: true, value: {kind: 'board', version: 2, description: '', lists, labels: [], fields: [], cards: [], flows: []}};
}

function parseLists(raw: unknown): Result<TplList[]> {
  if (!Array.isArray(raw) || raw.length > L.lists) return fail('too_many', `A template holds up to ${L.lists} lists.`);
  const out: TplList[] = [];
  for (const item of raw) {
    const o = obj(item);
    if (!o || !onlyKeys(o, ['name', 'color', 'wipLimit'])) return fail('invalid', 'A list has a name, a colour and a limit.');
    const name = str(o.name, 1, L.listName);
    if (name === null) return fail('invalid', `A list name has 1 to ${L.listName} characters.`);
    const color = o.color === undefined || o.color === null ? null : hex(o.color);
    if (color === null && o.color !== undefined && o.color !== null) return fail('invalid', 'Use a colour like #5B5BD6.');
    const wip = o.wipLimit;
    if (wip !== undefined && wip !== null && !(typeof wip === 'number' && Number.isSafeInteger(wip) && wip >= 1 && wip <= L.wip)) return fail('out_of_range', `A list limit is 1 to ${L.wip}.`);
    out.push({name, color, wipLimit: (wip as number | null | undefined) ?? null});
  }
  return {ok: true, value: out};
}

function parseLabels(raw: unknown): Result<TplLabel[]> {
  if (!Array.isArray(raw) || raw.length > L.labels) return fail('too_many', `A template holds up to ${L.labels} labels.`);
  const out: TplLabel[] = [];
  for (const item of raw) {
    const o = obj(item);
    if (!o || !onlyKeys(o, ['name', 'color'])) return fail('invalid', 'A label has a name and a colour.');
    const name = str(o.name, 0, L.labelName);
    const color = hex(o.color);
    if (name === null || color === null) return fail('invalid', `A label has up to ${L.labelName} characters and a colour like #5B5BD6.`);
    out.push({name, color});
  }
  return {ok: true, value: out};
}

function parseFields(raw: unknown): Result<TplField[]> {
  if (!Array.isArray(raw) || raw.length > L.fields) return fail('too_many', `A template holds up to ${L.fields} custom fields.`);
  const out: TplField[] = [];
  for (const item of raw) {
    const o = obj(item);
    if (!o || !onlyKeys(o, ['name', 'type', 'options'])) return fail('invalid', 'A field has a name, a type and options.');
    const name = str(o.name, 1, L.fieldName);
    if (name === null) return fail('invalid', `A field name has 1 to ${L.fieldName} characters.`);
    if (typeof o.type !== 'string' || !(FIELD_TYPES as readonly string[]).includes(o.type)) return fail('invalid', 'Unknown field type.');
    const type = o.type as FieldType;
    const rawOptions = o.options ?? [];
    if (!Array.isArray(rawOptions) || rawOptions.length > L.options) return fail('too_many', `A field holds up to ${L.options} options.`);
    if (!OPTION_TYPES.includes(type) && rawOptions.length) return fail('invalid', 'Only a dropdown or multi-select field has options.');
    const options: TplField['options'] = [];
    for (const opt of rawOptions) {
      const p = obj(opt);
      const n = p && onlyKeys(p, ['name', 'color']) ? str(p.name, 1, L.labelName) : null;
      const color = p ? hex(p.color) : null;
      if (n === null || color === null) return fail('invalid', `An option has 1 to ${L.labelName} characters and a colour.`);
      options.push({name: n, color});
    }
    out.push({name, type, options});
  }
  return {ok: true, value: out};
}

function parseValue(raw: unknown, fields: TplField[]): TplValue | null {
  const o = obj(raw);
  if (!o || !onlyKeys(o, ['field', 'value']) || !isIndex(o.field, fields.length)) return null;
  const field = fields[o.field]!;
  const value = o.value;
  if (!VALUE_TYPES.includes(field.type)) return null;
  switch (field.type) {
    case 'text': {
      const s = str(value, 1, L.fieldText);
      return s === null ? null : {field: o.field, value: s};
    }
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12 ? {field: o.field, value} : null;
    case 'date':
      return isDays(value) ? {field: o.field, value} : null;
    case 'checkbox':
      return typeof value === 'boolean' ? {field: o.field, value} : null;
    case 'dropdown':
      return isIndex(value, field.options.length) ? {field: o.field, value} : null;
    case 'multi': {
      if (!Array.isArray(value) || value.length < 1 || value.length > L.picks) return null;
      if (!value.every(x => isIndex(x, field.options.length)) || new Set(value).size !== value.length) return null;
      return {field: o.field, value: [...(value as number[])].sort((a, b) => a - b)};
    }
    case 'url': {
      const url = typeof value === 'string' ? parseFieldUrl(value) : null;
      return url ? {field: o.field, value: url} : null;
    }
    default:
      return null;
  }
}

function parseCards(raw: unknown, lists: number, labels: number, fields: TplField[]): Result<TplCard[]> {
  if (!Array.isArray(raw) || raw.length > L.cards) return fail('too_many', `A template holds up to ${L.cards} cards.`);
  if (raw.length && !lists) return fail('invalid', 'Cards need a list.');
  const keys = ['list', 'title', 'description', 'labels', 'priority', 'done', 'cover', 'parent', 'dueInDays', 'startInDays', 'checklists', 'fields'];
  const out: TplCard[] = [];
  let totalItems = 0;
  for (const item of raw) {
    const o = obj(item);
    if (!o || !onlyKeys(o, keys)) return fail('invalid', 'That template has a card with fields Lanefold does not know.');
    if (!isIndex(o.list, lists)) return fail('invalid', 'A card names a list the template does not have.');
    const title = str(o.title, 1, L.title);
    if (title === null) return fail('invalid', `A card title has 1 to ${L.title} characters.`);
    const description = o.description === undefined ? '' : str(o.description, 0, L.cardDescription);
    if (description === null) return fail('invalid', `A card description has up to ${L.cardDescription} characters.`);
    const rawLabels = o.labels ?? [];
    if (!Array.isArray(rawLabels) || rawLabels.length > labels || !rawLabels.every(x => isIndex(x, labels)) || new Set(rawLabels).size !== rawLabels.length) {
      return fail('invalid', 'A card names a label the template does not have.');
    }
    const priority = o.priority ?? 'none';
    if (typeof priority !== 'string' || !(PRIORITIES as readonly string[]).includes(priority)) return fail('invalid', 'Unknown priority.');
    if (o.done !== undefined && typeof o.done !== 'boolean') return fail('invalid', 'Done is true or false.');
    const cover = o.cover === undefined || o.cover === null ? null : isCoverColor(o.cover) ? o.cover : undefined;
    if (cover === undefined) return fail('invalid', 'Unknown cover colour.');
    const parent = o.parent === undefined || o.parent === null ? null : isIndex(o.parent, raw.length) ? o.parent : undefined;
    if (parent === undefined) return fail('invalid', 'A sub-card names a card the template does not have.');
    for (const key of ['dueInDays', 'startInDays'] as const) {
      if (o[key] !== undefined && o[key] !== null && !isDays(o[key])) return fail('out_of_range', `A date is ${L.minDays} to ${L.maxDays} days after the board is made.`);
    }
    const due = (o.dueInDays as number | null | undefined) ?? null;
    const start = (o.startInDays as number | null | undefined) ?? null;
    if (due !== null && start !== null && due < start) return fail('invalid', 'The due date must not be before the start date.');
    const rawLists = o.checklists ?? [];
    if (!Array.isArray(rawLists) || rawLists.length > L.checklists) return fail('too_many', `A card holds up to ${L.checklists} checklists.`);
    const checklists: TplCard['checklists'] = [];
    for (const rl of rawLists) {
      const c = obj(rl);
      const t = c && onlyKeys(c, ['title', 'items']) ? str(c.title, 1, L.checklistTitle) : null;
      if (!c || t === null) return fail('invalid', `A checklist title has 1 to ${L.checklistTitle} characters.`);
      if (!Array.isArray(c.items) || c.items.length > L.items) return fail('too_many', `A checklist holds up to ${L.items} items.`);
      const items: {text: string; done: boolean}[] = [];
      for (const ri of c.items) {
        const it = obj(ri);
        const text = it && onlyKeys(it, ['text', 'done']) ? str(it.text, 1, L.itemText) : null;
        if (!it || text === null || (it.done !== undefined && typeof it.done !== 'boolean')) return fail('invalid', `A checklist item has 1 to ${L.itemText} characters.`);
        items.push({text, done: it.done === true});
      }
      totalItems += items.length;
      if (totalItems > L.totalItems) return fail('too_many', `A template holds up to ${L.totalItems} checklist items.`);
      checklists.push({title: t, items});
    }
    const rawValues = o.fields ?? [];
    if (!Array.isArray(rawValues) || rawValues.length > fields.length) return fail('invalid', 'A card has a value for a field the template does not have.');
    const values: TplValue[] = [];
    for (const rv of rawValues) {
      const val = parseValue(rv, fields);
      if (!val || values.some(x => x.field === val.field)) return fail('invalid', 'A card has a field value that does not fit its field.');
      values.push(val);
    }
    out.push({list: o.list, title, description, labels: rawLabels as number[], priority: priority as Priority, done: o.done === true, cover, parent, dueInDays: due, startInDays: start, checklists, fields: values});
  }
  // Sub-cards: one level (a parent has no parent), never itself, at most 50 under one parent.
  const children = new Map<number, number>();
  for (const [i, card] of out.entries()) {
    if (card.parent === null) continue;
    if (card.parent === i || out[card.parent]!.parent !== null) return fail('invalid', 'A sub-card cannot have sub-cards of its own.');
    children.set(card.parent, (children.get(card.parent) ?? 0) + 1);
    if (children.get(card.parent)! > L.subCards) return fail('too_many', `A card holds up to ${L.subCards} sub-cards.`);
  }
  return {ok: true, value: out};
}

type Counts = {lists: number; labels: number; fields: TplField[]};

function parseFlows(raw: unknown, counts: Counts): Result<TplFlow[]> {
  if (!Array.isArray(raw) || raw.length > L.flows) return fail('too_many', `A template holds up to ${L.flows} flows.`);
  const out: TplFlow[] = [];
  const buttons = {card_button: 0, board_button: 0};
  for (const item of raw) {
    const o = obj(item);
    if (!o || !onlyKeys(o, ['name', 'enabled', 'config'])) return fail('invalid', 'A flow has a name, a switch and a config.');
    const name = parseName(o.name, {});
    if (name === null) return fail('invalid', 'A flow needs a name of up to 80 characters.');
    if (o.enabled !== undefined && typeof o.enabled !== 'boolean') return fail('invalid', 'A flow is on or off.');
    const config = readConfig(o.config);
    if (!config || !templateFlowFits(config, counts)) return fail('invalid', 'A flow in this template names something a template cannot hold.');
    const kind = config.trigger.kind;
    if (kind === 'card_button' || kind === 'board_button') {
      buttons[kind] += 1;
      if (buttons[kind] > MAX_BUTTONS) return fail('too_many', `A template holds up to ${MAX_BUTTONS} buttons of each kind.`);
    }
    out.push({name, enabled: o.enabled !== false, config});
  }
  return {ok: true, value: out};
}

const ref = (id: number | null | undefined, length: number) => id === null || id === undefined || (id >= 1 && id <= length);

/**
 * May this flow config (references as position + 1) live in a template? No person, no other board, no person field,
 * no email to a named person, every list, label, field and option inside the template, and the Flow cross rules held.
 */
export function templateFlowFits(config: FlowConfig, counts: Counts): boolean {
  const t = config.trigger;
  if (!ref(t.laneId, counts.lists)) return false;
  if (t.kind === 'card_moved' && !t.laneId) return false;
  if (t.kind === 'label_added' && !ref(t.labelId, counts.labels)) return false;
  if (t.kind === 'member_added' && t.userId !== null) return false;
  for (const c of config.conditions) {
    if (c.type === 'label' && !ref(c.labelId, counts.labels)) return false;
    if (c.type === 'member' && c.userId !== null) return false;
  }
  for (const a of config.actions) {
    switch (a.type) {
      case 'assign':
      case 'move_board':
        return false;
      case 'notify':
        if (a.target === 'user' || a.userId !== null) return false;
        break;
      case 'unassign':
        if (a.userId !== null) return false;
        break;
      case 'email':
        if (a.to === 'user' || a.userId !== null) return false;
        break;
      case 'add_label':
      case 'remove_label':
        if (!ref(a.labelId, counts.labels)) return false;
        break;
      case 'move':
        if (!ref(a.laneId, counts.lists)) return false;
        break;
      case 'set_field': {
        if (!ref(a.fieldId, counts.fields.length)) return false;
        const field = counts.fields[a.fieldId - 1]!;
        if (!SETTABLE.includes(field.type)) return false;
        if (a.value === null) break;
        if (field.type === 'dropdown' && !(typeof a.value === 'number' && Number.isSafeInteger(a.value) && ref(a.value, field.options.length))) return false;
        if (field.type === 'text' && typeof a.value !== 'string') return false;
        if (field.type === 'number' && typeof a.value !== 'number') return false;
        if (field.type === 'checkbox' && typeof a.value !== 'boolean') return false;
        break;
      }
      default:
        break;
    }
  }
  return Object.keys(crossRules(config)).length === 0;
}

/* --------------------------------------------------------------------------------------- dates */

const DAY = 86_400_000;
const dayNumber = (d: Date) => Math.floor(d.getTime() / DAY);
/** A stored day (`@db.Date`, UTC midnight) as days after `today`; null when out of the template's range. */
export function daysAfter(date: Date | null, today: Date): number | null {
  if (!date) return null;
  const n = dayNumber(date) - dayNumber(today);
  return n >= L.minDays && n <= L.maxDays ? n : null;
}
/** Days after `today` back into a day (UTC midnight). */
export const dayFrom = (days: number | null, today: Date): Date | null => (days === null ? null : new Date((dayNumber(today) + days) * DAY));

/* ---------------------------------------------------------------------------------- flow remapping */

export type IdMaps = {
  lanes: ReadonlyMap<number, number>;
  labels: ReadonlyMap<number, number>;
  /** field id → its position, type and option ids → option positions. */
  fields: ReadonlyMap<number, {index: number; type: string; options: ReadonlyMap<number, number>}>;
};

/**
 * A board's flow config into a template's (references as position + 1). A trigger or condition naming a person, or
 * something not in the template, drops the whole flow (`null`): dropping a condition would make the flow do more. An
 * action that cannot travel is dropped by itself; a flow left with no action is dropped.
 */
export function flowToTemplate(config: FlowConfig, maps: IdMaps): {config: FlowConfig; droppedActions: number} | null {
  const lane = (id: number | null | undefined) => (id === null || id === undefined ? null : maps.lanes.has(id) ? maps.lanes.get(id)! + 1 : undefined);
  const label = (id: number | null) => (id === null ? null : maps.labels.has(id) ? maps.labels.get(id)! + 1 : undefined);
  const t = config.trigger;
  let trigger: Trigger;
  if (t.kind === 'member_added') {
    if (t.userId !== null) return null;
    trigger = {kind: 'member_added', userId: null};
  } else if (t.kind === 'label_added') {
    const l = label(t.labelId);
    if (l === undefined) return null;
    trigger = {kind: 'label_added', labelId: l};
  } else if ('laneId' in t && t.laneId !== undefined && t.laneId !== null) {
    const l = lane(t.laneId);
    if (l === undefined || l === null) return null;
    trigger = {...t, laneId: l} as Trigger;
  } else trigger = t;
  const conditions: Condition[] = [];
  for (const c of config.conditions) {
    if (c.type === 'member') {
      if (c.userId !== null) return null;
      conditions.push(c);
    } else if (c.type === 'label') {
      const l = label(c.labelId);
      if (l === undefined || l === null) return null;
      conditions.push({...c, labelId: l});
    } else conditions.push(c);
  }
  const actions: FlowAction[] = [];
  for (const a of config.actions) {
    const kept = actionToTemplate(a, maps, lane, label);
    if (kept) actions.push(kept);
  }
  if (!actions.length) return null;
  return {config: {trigger, conditions, actions}, droppedActions: config.actions.length - actions.length};
}

function actionToTemplate(
  a: FlowAction,
  maps: IdMaps,
  lane: (id: number) => number | null | undefined,
  label: (id: number) => number | null | undefined
): FlowAction | null {
  switch (a.type) {
    case 'assign':
    case 'move_board':
      return null;
    case 'notify':
      return a.target === 'assignees' ? {type: 'notify', target: 'assignees', userId: null} : null;
    case 'unassign':
      return a.userId === null ? a : null;
    case 'email':
      return a.to === 'user' ? null : {...a, userId: null};
    case 'add_label':
    case 'remove_label': {
      const l = label(a.labelId);
      return l ? {type: a.type, labelId: l} : null;
    }
    case 'move': {
      const l = lane(a.laneId);
      return l ? {type: 'move', laneId: l} : null;
    }
    case 'set_field': {
      const f = maps.fields.get(a.fieldId);
      if (!f || !SETTABLE.includes(f.type)) return null;
      if (f.type === 'dropdown' && typeof a.value === 'number') {
        const o = f.options.get(a.value);
        return o === undefined ? null : {type: 'set_field', fieldId: f.index + 1, value: o + 1};
      }
      return {type: 'set_field', fieldId: f.index + 1, value: a.value};
    }
    default:
      return a;
  }
}

/** A template's flow config (references as position + 1) onto a new board's ids. The payload was parsed first. */
export function flowFromTemplate(config: FlowConfig, ids: {lanes: number[]; labels: number[]; fields: number[]; options: number[][]}): FlowConfig {
  const lane = (n: number) => ids.lanes[n - 1]!;
  const label = (n: number) => ids.labels[n - 1]!;
  const t = config.trigger;
  const trigger: Trigger =
    t.kind === 'label_added' ? {kind: 'label_added', labelId: t.labelId === null ? null : label(t.labelId)}
    : 'laneId' in t && typeof t.laneId === 'number' ? ({...t, laneId: lane(t.laneId)} as Trigger)
    : t;
  const conditions = config.conditions.map(c => (c.type === 'label' ? {...c, labelId: label(c.labelId)} : c));
  const actions = config.actions.map((a): FlowAction => {
    if (a.type === 'add_label' || a.type === 'remove_label') return {type: a.type, labelId: label(a.labelId)};
    if (a.type === 'move') return {type: 'move', laneId: lane(a.laneId)};
    if (a.type === 'set_field') {
      const value = typeof a.value === 'number' && ids.options[a.fieldId - 1]!.length ? ids.options[a.fieldId - 1]![a.value - 1]! : a.value;
      return {type: 'set_field', fieldId: ids.fields[a.fieldId - 1]!, value};
    }
    return a;
  });
  return {trigger, conditions, actions};
}

/* -------------------------------------------------------------------------------- build from a board */

export type SourceBoard = {
  lanes: {id: number; name: string; colorHex: string | null; wipLimit: number | null}[];
  labels: {id: number; name: string; colorHex: string}[];
  fields: {id: number; name: string; type: string; options: {id: number; name: string; colorHex: string}[]}[];
  /** Open cards of open lanes. */
  cards: {
    id: number;
    laneId: number;
    position: string;
    title: string;
    descriptionMd: string;
    priority: string;
    completedAt: Date | null;
    coverColor: string | null;
    parentCardId: number | null;
    dueDate: Date | null;
    startDate: Date | null;
    labels: {labelId: number}[];
    checklists: {title: string; items: {text: string; doneAt: Date | null}[]}[];
    fieldValues: {fieldId: number; textValue: string | null; numberValue: number | null; dateValue: Date | null; boolValue: boolean | null; optionId: number | null; urlValue: string | null}[];
    fieldOptions: {fieldId: number; optionId: number}[];
  }[];
  flows: {name: string; enabled: boolean; config: unknown}[];
};

/**
 * A template payload from a board's rows (pure). Only what a template may hold is read from the rows: no person value,
 * assignee, comment or file is even passed in. Archived rows are left out by the caller's query. Dates become days
 * after `today`. Returns what flows and actions were left out.
 */
export function buildBoardPayload(src: SourceBoard, opts: {description: string; cards: boolean; today: Date}): {payload: BoardPayload; dropped: {flows: number; actions: number}} {
  const lanes = src.lanes.slice(0, L.lists);
  const labels = src.labels.slice(0, L.labels);
  const fields = src.fields.slice(0, L.fields).filter(f => (FIELD_TYPES as readonly string[]).includes(f.type));
  const laneIndex = new Map(lanes.map((l, i) => [l.id, i]));
  const labelIndex = new Map(labels.map((l, i) => [l.id, i]));
  const fieldInfo = new Map(fields.map((f, i) => [f.id, {index: i, type: f.type, options: new Map(f.options.slice(0, L.options).map((o, j) => [o.id, j]))}]));

  const cards: TplCard[] = [];
  if (opts.cards) {
    const sorted = src.cards
      .filter(c => laneIndex.has(c.laneId))
      .sort((a, b) => laneIndex.get(a.laneId)! - laneIndex.get(b.laneId)! || (a.position < b.position ? -1 : a.position > b.position ? 1 : a.id - b.id))
      .slice(0, L.cards);
    const cardIndex = new Map(sorted.map((c, i) => [c.id, i]));
    let itemsLeft: number = L.totalItems;
    for (const c of sorted) {
      const values: TplValue[] = [];
      for (const v of c.fieldValues) {
        const f = fieldInfo.get(v.fieldId);
        if (!f) continue;
        const value =
          f.type === 'text' ? v.textValue
          : f.type === 'number' ? v.numberValue
          : f.type === 'date' ? daysAfter(v.dateValue, opts.today)
          : f.type === 'checkbox' ? v.boolValue
          : f.type === 'dropdown' ? (v.optionId === null ? null : (f.options.get(v.optionId) ?? null))
          : f.type === 'url' ? v.urlValue
          : null; // person: never
        if (value !== null && value !== '' && !values.some(x => x.field === f.index)) values.push({field: f.index, value});
      }
      const picks = new Map<number, number[]>();
      for (const p of c.fieldOptions) {
        const f = fieldInfo.get(p.fieldId);
        const o = f?.type === 'multi' ? f.options.get(p.optionId) : undefined;
        if (f && o !== undefined) picks.set(f.index, [...(picks.get(f.index) ?? []), o]);
      }
      for (const [field, list] of picks) {
        const value = [...new Set(list)].sort((a, b) => a - b).slice(0, L.picks);
        if (!values.some(x => x.field === field)) values.push({field, value});
      }
      const checklists = c.checklists.slice(0, L.checklists).map(list => {
        const items = list.items.slice(0, Math.min(L.items, itemsLeft)).map(i => ({text: i.text, done: i.doneAt !== null}));
        itemsLeft -= items.length;
        return {title: list.title, items};
      });
      const parentIndex = c.parentCardId === null ? undefined : cardIndex.get(c.parentCardId);
      const parentCard = parentIndex === undefined ? undefined : sorted[parentIndex];
      const due = daysAfter(c.dueDate, opts.today);
      const start = daysAfter(c.startDate, opts.today);
      cards.push({
        list: laneIndex.get(c.laneId)!,
        title: c.title.slice(0, L.title),
        description: c.descriptionMd.slice(0, L.cardDescription),
        labels: [...new Set(c.labels.flatMap(l => (labelIndex.has(l.labelId) ? [labelIndex.get(l.labelId)!] : [])))],
        priority: (PRIORITIES as readonly string[]).includes(c.priority) ? (c.priority as Priority) : 'none',
        done: c.completedAt !== null,
        cover: isCoverColor(c.coverColor) ? c.coverColor : null,
        // One level: a parent that is itself a sub-card (or not in the template) is not kept.
        parent: parentIndex !== undefined && parentIndex !== cardIndex.get(c.id) && parentCard?.parentCardId === null ? parentIndex : null,
        dueInDays: due,
        startInDays: start !== null && due !== null && start > due ? null : start,
        checklists,
        fields: values,
      });
    }
  }

  const flows: TplFlow[] = [];
  let droppedFlows = 0;
  let droppedActions = 0;
  for (const f of src.flows.slice(0, L.flows)) {
    const config = readConfig(f.config);
    const mapped = config ? flowToTemplate(config, {lanes: laneIndex, labels: labelIndex, fields: fieldInfo}) : null;
    if (!mapped) {
      droppedFlows += 1;
      continue;
    }
    droppedActions += mapped.droppedActions;
    flows.push({name: f.name.slice(0, 80), enabled: f.enabled, config: mapped.config});
  }
  // Buttons over the cap (a board keeps 10 of each, so only a hand-edited board could) are dropped like any other.
  const seen = {card_button: 0, board_button: 0};
  const keptFlows = flows.filter(f => {
    const k = f.config.trigger.kind;
    if (k !== 'card_button' && k !== 'board_button') return true;
    seen[k] += 1;
    if (seen[k] <= MAX_BUTTONS) return true;
    droppedFlows += 1;
    return false;
  });

  return {
    payload: {
      kind: 'board',
      version: 2,
      description: opts.description,
      lists: lanes.map(l => ({name: l.name, color: hex(l.colorHex), wipLimit: l.wipLimit})),
      labels: labels.map(l => ({name: l.name, color: hex(l.colorHex) ?? '#8B8D98'})),
      fields: fields.map(f => ({name: f.name, type: f.type as FieldType, options: OPTION_TYPES.includes(f.type) ? f.options.slice(0, L.options).map(o => ({name: o.name, color: hex(o.colorHex) ?? '#8B8D98'})) : []})),
      cards,
      flows: keptFlows,
    },
    dropped: {flows: droppedFlows, actions: droppedActions},
  };
}

/* ------------------------------------------------------------------------------------- starters */

/**
 * A built-in starter's payload (src/content/templates.ts), parsed like any other. `listNames`: the list names in the
 * person's language, exactly one per list (checked by the route), else the English ones.
 */
export function starterPayload(id: string, listNames?: string[]): BoardPayload | null {
  const s = starterById(id);
  if (!s) return null;
  const parsed = parseBoardPayload({
    kind: 'board',
    version: 2,
    description: s.summary,
    lists: s.lists.map((l, i) => ({name: listNames?.[i] ?? l.name, color: l.color ?? null, wipLimit: l.wipLimit ?? null})),
    labels: s.labels,
    fields: s.fields.map(f => ({name: f.name, type: f.type, options: f.options ?? []})),
    cards: s.cards.map(c => ({...c, checklists: (c.checklists ?? []).map(l => ({title: l.title, items: l.items.map(text => ({text, done: false}))}))})),
    flows: s.flows.map(f => ({name: f.name, enabled: true, config: f.config})),
  });
  return parsed.ok ? parsed.value : null;
}

/** What the New board dialog shows of a payload: each list with its card count, and how much else comes with it. */
export function previewOf(p: BoardPayload) {
  const perList = p.lists.map(() => 0);
  for (const c of p.cards) perList[c.list] = (perList[c.list] ?? 0) + 1;
  return {
    description: p.description,
    lists: p.lists.map((l, i) => ({name: l.name, cards: perList[i] ?? 0})),
    cards: p.cards.length,
    labels: p.labels.length,
    fields: p.fields.length,
    flows: p.flows.length,
  };
}
