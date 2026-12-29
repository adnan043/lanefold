import type {Prisma} from '../generated/prisma/client';

/** Wire shapes of a board's custom fields and a card's values (shared by the card detail answer and the field routes). */
export const FIELD_TYPES = ['dropdown', 'text', 'number', 'date', 'checkbox', 'multi', 'url', 'person'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
/** The types whose values are picked from the field's own options (name + colour, the same limits). */
export const OPTION_TYPES: readonly string[] = ['dropdown', 'multi'];
export const FIELD_LIMITS = {perBoard: 20, optionsPerField: 30};
/** A board's fields in the order its people arranged them (ties: oldest first). */
export const FIELD_ORDER = [{position: 'asc'}, {id: 'asc'}] as const satisfies Prisma.CustomFieldOrderByWithRelationInput[];

export const fieldCols = {
  id: true,
  name: true,
  type: true,
  options: {orderBy: {id: 'asc'}, take: FIELD_LIMITS.optionsPerField, select: {id: true, name: true, colorHex: true}},
} as const satisfies Prisma.CustomFieldSelect;
type FieldRow = Prisma.CustomFieldGetPayload<{select: typeof fieldCols}>;

export const fieldShape = (f: FieldRow) => ({id: f.id, name: f.name, type: f.type as FieldType, options: f.options.map(o => ({id: o.id, name: o.name, colorHex: o.colorHex}))});

export const valueCols = {fieldId: true, textValue: true, numberValue: true, dateValue: true, boolValue: true, optionId: true, urlValue: true, personId: true} as const;
type ValueRow = Prisma.CardFieldValueGetPayload<{select: typeof valueCols}>;
/** A multi-select's chosen options (card_field_options), one row each. */
export const multiCols = {fieldId: true, optionId: true} as const;
/** A card's chosen options of one multi-select field (the Table read gets these straight from `array_agg`). */
export type PickGroup = {fieldId: number; optionIds: number[]};

/** One card's card_field_options rows grouped by field, in first-seen field order. */
export function pickGroups(rows: {fieldId: number; optionId: number}[]): PickGroup[] {
  const by = new Map<number, number[]>();
  for (const r of rows) {
    const list = by.get(r.fieldId);
    if (list) list.push(r.optionId);
    else by.set(r.fieldId, [r.optionId]);
  }
  return [...by].map(([fieldId, optionIds]) => ({fieldId, optionIds}));
}

/** A person value: a name only, never an email. `former`: they can no longer see the board (no name then). */
export type PersonValue = {id: number; name: string; former: boolean};
export type FieldValue = string | number | boolean | number[] | PersonValue | null;

/**
 * One value per field id, in the shape its type uses; a field with no value has no key. `multi` holds the card's
 * multi-select picks by field (`pickGroups`); `people` holds the person values' users who can still see the board, by id, with their names
 * (`boardPeople`): anyone else is a former member.
 */
export function valueMap(rows: ValueRow[], fields: {id: number; type: string}[], multi: PickGroup[] = [], people: ReadonlyMap<number, string> = new Map()): Record<string, FieldValue> {
  const type = new Map(fields.map(f => [f.id, f.type]));
  const out: Record<string, FieldValue> = {};
  for (const r of rows) {
    const t = type.get(r.fieldId);
    const v =
      t === 'text' ? r.textValue
      : t === 'number' ? r.numberValue
      : t === 'date' ? (r.dateValue ? r.dateValue.toISOString().slice(0, 10) : null)
      : t === 'checkbox' ? r.boolValue
      : t === 'dropdown' ? r.optionId
      : t === 'url' ? r.urlValue
      : t === 'person' && r.personId !== null ? personValue(r.personId, people)
      : null;
    if (v !== null && v !== undefined) out[String(r.fieldId)] = v;
  }
  // Option order (ids ascending, as the field lists its options).
  for (const m of multi) if (type.get(m.fieldId) === 'multi' && m.optionIds.length) out[String(m.fieldId)] = [...m.optionIds].sort((a, b) => a - b);
  return out;
}

const personValue = (id: number, people: ReadonlyMap<number, string>): PersonValue => {
  const name = people.get(id);
  return name === undefined ? {id, name: '', former: true} : {id, name, former: false};
};

/** The person ids a set of value rows names (for `boardPeople`). */
export const personIds = (rows: {personId: number | null}[]) => [...new Set(rows.flatMap(r => (r.personId === null ? [] : [r.personId])))];
