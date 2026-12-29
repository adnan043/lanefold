/**
 * The advanced search grammar (docs/product/features/advanced-search.md): ONE pure module, used by the server
 * (`src/server/routes/search.ts` maps each condition to a fixed SQL fragment) and by the app (chips, help, problems).
 *
 *   free words              launch plan           every word must be found (title, description, comments, checklist, attachments)
 *   "a phrase"              "release notes"       the words together
 *   key:value               label:bug             an operator; values with spaces in quotes: label:"needs review"
 *   -word / -key:value      -draft -is:done       excludes
 *
 * No OR, no parentheses. Keys and fixed values are case-insensitive; an unknown key (or a key with no value) is plain
 * words. Nothing here builds SQL: it only says what was asked.
 */

export const MAX_QUERY_LENGTH = 200;
export const MAX_OPERATORS = 10;
export const MAX_TERMS = 8;
/** Shorter words are ignored. A 2-letter word matches card titles only. */
export const MIN_TERM_LENGTH = 2;
/** Descriptions, comments, checklist items and attachment names need a word of 3+ characters (trigram indexes). */
export const MIN_BODY_TERM_LENGTH = 3;

export const OPERATOR_KEYS = ['board', 'list', 'label', 'member', 'priority', 'due', 'is', 'has'] as const;
export type OperatorKey = (typeof OPERATOR_KEYS)[number];

/** The card priorities (`cards.priority`), most urgent first, and `none`. */
export const PRIORITY_VALUES = ['urgent', 'high', 'medium', 'low', 'none'] as const;
export const DUE_VALUES = ['overdue', 'today', 'week', 'month', 'none'] as const;
export const IS_VALUES = ['open', 'done', 'archived'] as const;
export const HAS_VALUES = ['attachments', 'checklist', 'cover', 'description', 'due'] as const;

/** Operators whose value is a name in the workspace (matched inside it, case-insensitively). */
export const NAME_KEYS: readonly OperatorKey[] = ['board', 'list', 'label', 'member'];

const FIXED: Partial<Record<OperatorKey, readonly string[]>> = {
  priority: PRIORITY_VALUES,
  due: DUE_VALUES,
  is: IS_VALUES,
  has: HAS_VALUES,
};

/** Other spellings people type, mapped to the value above. */
const ALIASES: Partial<Record<OperatorKey, Record<string, string>>> = {
  has: {attachment: 'attachments', checklists: 'checklist'},
};

export type SearchTerm = {text: string; negated: boolean; phrase: boolean};
export type SearchOperator = {
  key: OperatorKey;
  /** Fixed values in lower case (`high`, `overdue`, `me`); names as typed (matched case-insensitively). */
  value: string;
  negated: boolean;
  /** Where the operator is in `ParsedQuery.text` (with its minus and quotes), so a chip can remove it. */
  start: number;
  end: number;
};
export type QueryProblem =
  | {code: 'too_long'}
  | {code: 'too_many_operators'}
  | {code: 'too_many_words'}
  | {code: 'bad_value'; key: OperatorKey; value: string};
export type ParsedQuery = {
  /** The query with its spaces collapsed: what the offsets point into. */
  text: string;
  terms: SearchTerm[];
  operators: SearchOperator[];
  /** The first thing wrong with the query, or null. A query with a problem is not searched. */
  problem: QueryProblem | null;
};

const isKey = (value: string): value is OperatorKey => (OPERATOR_KEYS as readonly string[]).includes(value);

export const normalizeQuery = (raw: string) => raw.replace(/\s+/g, ' ').trim();

export function parseSearchQuery(raw: string): ParsedQuery {
  const text = normalizeQuery(typeof raw === 'string' ? raw : '');
  if (text.length > MAX_QUERY_LENGTH) return {text, terms: [], operators: [], problem: {code: 'too_long'}};
  const terms: SearchTerm[] = [];
  const operators: SearchOperator[] = [];
  let problem: QueryProblem | null = null;
  const n = text.length;
  let i = 0;

  const addTerm = (value: string, negated: boolean, phrase: boolean) => {
    const clean = value.trim();
    if (clean.length >= MIN_TERM_LENGTH) terms.push({text: clean, negated, phrase});
  };

  while (i < n) {
    if (text[i] === ' ') {
      i++;
      continue;
    }
    const start = i;
    let negated = false;
    if (text[i] === '-' && i + 1 < n && text[i + 1] !== ' ') {
      negated = true;
      i++;
    }
    // "a phrase" (an unclosed quote runs to the end).
    if (text[i] === '"') {
      const close = text.indexOf('"', i + 1);
      const end = close < 0 ? n : close + 1;
      addTerm(text.slice(i + 1, close < 0 ? n : close), negated, true);
      i = end;
      continue;
    }
    // A bare token, unless it is `key:"quoted value"`.
    let j = i;
    let quoted: {value: string; end: number} | null = null;
    while (j < n && text[j] !== ' ') {
      if (text[j] === ':' && text[j + 1] === '"' && isKey(text.slice(i, j).toLowerCase())) {
        const close = text.indexOf('"', j + 2);
        quoted = {value: text.slice(j + 2, close < 0 ? n : close), end: close < 0 ? n : close + 1};
        break;
      }
      j++;
    }
    if (quoted) {
      const key = text.slice(i, j).toLowerCase() as OperatorKey;
      const value = quoted.value.trim();
      if (value) operators.push(operatorOf(key, value, negated, start, quoted.end));
      i = quoted.end;
      continue;
    }
    const token = text.slice(i, j);
    const colon = token.indexOf(':');
    const key = colon > 0 ? token.slice(0, colon).toLowerCase() : '';
    const value = colon > 0 ? token.slice(colon + 1) : '';
    if (isKey(key) && value) operators.push(operatorOf(key, value, negated, start, j));
    else addTerm(token, negated, false);
    i = j;
  }

  for (const op of operators) {
    const allowed = FIXED[op.key];
    if (allowed && !allowed.includes(op.value)) {
      problem = {code: 'bad_value', key: op.key, value: op.value};
      break;
    }
  }
  if (!problem && operators.length > MAX_OPERATORS) problem = {code: 'too_many_operators'};
  if (!problem && terms.length > MAX_TERMS) problem = {code: 'too_many_words'};
  return {text, terms, operators, problem};
}

function operatorOf(key: OperatorKey, raw: string, negated: boolean, start: number, end: number): SearchOperator {
  let value = raw;
  if (FIXED[key] || (key === 'member' && raw.toLowerCase() === 'me')) {
    value = raw.toLowerCase();
    value = ALIASES[key]?.[value] ?? value;
  }
  return {key, value, negated, start, end};
}

/** Nothing to search: no usable word and no operator. */
export const isBlankQuery = (parsed: ParsedQuery) => parsed.terms.length === 0 && parsed.operators.length === 0;

/** The longest word or phrase that is not excluded: the one a result's "matched in" and snippet are about. */
export function primaryTerm(parsed: ParsedQuery): SearchTerm | null {
  let best: SearchTerm | null = null;
  for (const term of parsed.terms) if (!term.negated && (!best || term.text.length > best.text.length)) best = term;
  return best;
}

/** The words and phrases that are not excluded, as one line (boards and people are matched on it). */
export const wordsOf = (parsed: ParsedQuery) =>
  parsed.terms
    .filter(t => !t.negated)
    .map(t => t.text)
    .join(' ');

/** The query without one operator (a removed chip); `text` is the `ParsedQuery.text` the operator came from. */
export const removeOperator = (text: string, op: Pick<SearchOperator, 'start' | 'end'>) => normalizeQuery(`${text.slice(0, op.start)} ${text.slice(op.end)}`);

/** The operator as it is typed, quoted when its value has a space (for chips and the help list). */
export const operatorText = (op: Pick<SearchOperator, 'key' | 'value' | 'negated'>) =>
  `${op.negated ? '-' : ''}${op.key}:${/[\s"]/.test(op.value) ? `"${op.value.replace(/"/g, '')}"` : op.value}`;

/** English words for a problem (the server's 422 message; the app shows its own translated text from the code). */
export function problemMessage(problem: QueryProblem): string {
  switch (problem.code) {
    case 'too_long':
      return `Use at most ${MAX_QUERY_LENGTH} characters.`;
    case 'too_many_operators':
      return `Use at most ${MAX_OPERATORS} operators.`;
    case 'too_many_words':
      return `Use at most ${MAX_TERMS} words.`;
    case 'bad_value':
      return `${problem.key}: takes ${(FIXED[problem.key] ?? []).join(', ')}.`;
  }
}

/** The allowed values of a fixed operator (empty for name operators). */
export const valuesOf = (key: OperatorKey): readonly string[] => FIXED[key] ?? [];
