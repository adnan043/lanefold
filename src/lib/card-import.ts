/**
 * CSV and Jira import (roadmap item 18, docs/product/features/import-export.md). PURE: no I/O, no React, no DOM. The
 * browser builds the plan (column mapping, dry run, chunks); the server re-checks every chunk with `checkGenCard`, the
 * very same rules, and the unit tests call it directly.
 *
 * What comes in is an untrusted spreadsheet. What goes out is a small normalized plan (lists, labels, cards with their
 * people BY NAME, a parent card and comments) whose every string is length-capped. People are never matched by email:
 * a name that looks like an address is dropped and counted, and the server resolves names among the people who can be
 * on the board. Comments are written as the importing user's, with the original author named in the text (the Trello
 * import's rule: nobody is impersonated).
 */

import {checkLabels, checkLanes, isImportId, jsonBytes, type Checked, type ImpComment, type ImpLabel, type ImpLane} from './trello-import';

export {checkLabels, checkLanes, isImportId};

export const CARD_IMPORT_LIMITS = {
  /** Largest file the browser reads. */
  fileBytes: 10 * 1024 * 1024,
  /** Columns read (Jira repeats Comment and Attachment, one column each). */
  columns: 2000,
  cards: 2000,
  lanes: 50,
  labels: 50,
  /** Same safety cap as `MAX_CARDS_PER_LANE` on the server: a list past it continues in "<name> (2)". */
  cardsPerLane: 500,
  chunkCards: 40,
  chunkBytes: 48_000,
  cardBytes: 40_000,
  name: 80,
  laneName: 80,
  labelName: 40,
  title: 200,
  desc: 10_000,
  peoplePerCard: 10,
  personName: 80,
  /** Distinct names one import may ask the server about. */
  peopleTotal: 500,
  comments: 20,
  commentText: 2000,
  author: 80,
  ext: 64,
} as const;

/** `lanefold`: one board of a Lanefold "Download with files" ZIP (item 20, src/lib/lanefold-import.ts). */
export type ImportSource = 'csv' | 'jira' | 'lanefold';
export const IMPORT_SOURCES: readonly ImportSource[] = ['csv', 'jira', 'lanefold'];
export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export type GenCard = {
  ext: string;
  lane: string;
  title: string;
  desc: string;
  /** `YYYY-MM-DD` or null. */
  due: string | null;
  done: boolean;
  priority: Priority;
  /** External label ids. */
  labels: string[];
  /** Display names; the server matches them. */
  people: string[];
  /** External id of the parent card in the same import, or null. */
  parent: string | null;
  comments: ImpComment[];
};

export type GenPlan = {board: {name: string}; lanes: ImpLane[]; labels: ImpLabel[]; cards: GenCard[]};

export type GenSummary = {
  boardName: string;
  cards: number;
  lanes: number;
  labels: number;
  subCards: number;
  comments: number;
  /** Distinct people names in the file. */
  people: number;
  maxLaneCards: number;
};

export type GenWarningCode =
  | 'rows_no_title'
  | 'cards_over_limit'
  | 'lanes_over_limit'
  | 'labels_over_limit'
  | 'lists_split'
  | 'due_unreadable'
  | 'priority_unknown'
  | 'text_shortened'
  | 'people_email_skipped'
  | 'people_over_limit'
  | 'comments_dropped'
  | 'comments_too_big'
  | 'columns_over_limit'
  | 'subtask_depth'
  | 'parent_missing'
  | 'duplicate_keys'
  | 'attachments_skipped'
  | 'archived_skipped'
  | 'checklists_skipped';

export type GenWarning = {code: GenWarningCode; count: number};

export type GenParseResult =
  | {ok: true; plan: GenPlan; summary: GenSummary; warnings: GenWarning[]; people: string[]}
  | {ok: false; error: 'empty' | 'no_title' | 'not_jira'};

/* ------------------------------------------------------------------ helpers */

const EXT_RE = /^[A-Za-z0-9_-]{1,64}$/;
const GREY = '#8B8F97';

export const clean = (s: string): string => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

export function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = max;
  const code = s.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return s.slice(0, end);
}

/** Looks like an email address: never sent to the server as a person, never written into a card. */
export const looksLikeEmail = (s: string): boolean => /[^\s@]+@[^\s@]+/.test(s);

/** The key a name is matched by, here and in the server's SQL (`lower(btrim(name))`). */
export const nameKey = (s: string): string => s.trim().toLowerCase();

export class Warnings {
  private map = new Map<GenWarningCode, number>();
  bump(code: GenWarningCode, n = 1) {
    if (n > 0) this.map.set(code, (this.map.get(code) ?? 0) + n);
  }
  list(): GenWarning[] {
    return [...this.map.entries()].map(([code, count]) => ({code, count}));
  }
}

/* -------------------------------------------------------------------- dates */

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const monthOf = (s: string): number | undefined => {
  const k = s.toLowerCase().replace(/\.$/, '');
  return MONTHS[k] ?? MONTHS[k.slice(0, 3)];
};

export type DateOrder = 'dmy' | 'mdy';

function ymd(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const s = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const probe = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(probe.getTime()) && probe.toISOString().slice(0, 10) === s ? s : null;
}

const NUMERIC_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{2}|\d{4})\b/;

/** Day-first when any numeric date in the column has a first part over 12 (or uses dots), else month-first. */
export function detectDateOrder(values: readonly string[]): DateOrder {
  for (const v of values) {
    const m = NUMERIC_DATE.exec(v.trim());
    if (m && (Number(m[1]) > 12 || m[2] === '.')) return 'dmy';
  }
  return 'mdy';
}

/** `YYYY-MM-DD` from the common date formats (spec), or null. The time of day, if any, is ignored. */
export function parseDay(raw: string, order: DateOrder = 'mdy'): string | null {
  const v = raw.trim();
  if (!v) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T\s])/.exec(v);
  if (m) return ymd(Number(m[1]), Number(m[2]), Number(m[3]));
  // Jira: 04/Mar/26 10:21 AM
  m = /^(\d{1,2})[/ -]([A-Za-z]{3,9}\.?)[/ -](\d{2}|\d{4})\b/.exec(v);
  if (m && monthOf(m[2]!)) return ymd(Number(m[3]), monthOf(m[2]!)!, Number(m[1]));
  // Mar 4, 2026 / March 4 2026
  m = /^([A-Za-z]{3,9}\.?)\s+(\d{1,2}),?\s+(\d{4})\b/.exec(v);
  if (m && monthOf(m[1]!)) return ymd(Number(m[3]), monthOf(m[1]!)!, Number(m[2]));
  m = NUMERIC_DATE.exec(v);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[3]);
    return order === 'dmy' || m[2] === '.' ? ymd(Number(m[4]), b, a) : ymd(Number(m[4]), a, b);
  }
  return null;
}

/* ---------------------------------------------------------- shared builders */

const DONE_WORDS = new Set(['yes', 'y', 'true', '1', 'done', 'x', 'completed', 'complete']);
export const isDoneWord = (s: string): boolean => DONE_WORDS.has(s.trim().toLowerCase());

export function csvPriority(s: string): Priority | null {
  const v = s.trim().toLowerCase();
  if (!v || v === 'none') return 'none';
  return v === 'urgent' || v === 'high' || v === 'medium' || v === 'low' ? v : null;
}

export function jiraPriority(s: string): Priority | null {
  const v = s.trim().toLowerCase();
  if (!v) return 'none';
  if (v === 'highest' || v === 'blocker') return 'urgent';
  if (v === 'high' || v === 'critical' || v === 'major') return 'high';
  if (v === 'medium' || v === 'normal') return 'medium';
  if (v === 'low' || v === 'lowest' || v === 'trivial' || v === 'minor') return 'low';
  return null;
}

/** Lists and labels made in first-seen order, with the caps; a list past `cardsPerLane` continues in "<name> (2)". */
class PlanBuilder {
  lanes: ImpLane[] = [];
  labels: ImpLabel[] = [];
  private laneByKey = new Map<string, {base: string; parts: string[]; counts: number[]}>();
  private labelByKey = new Map<string, string>();
  private names = new Map<string, string>();
  constructor(private warn: Warnings) {}

  /** The lane ext for one more card in list `name`, or null when the list cap is reached. */
  laneFor(rawName: string): string | null {
    const name = cut(clean(rawName).trim(), CARD_IMPORT_LIMITS.laneName - 5) || 'To do';
    const key = nameKey(name);
    let entry = this.laneByKey.get(key);
    if (!entry) {
      if (this.lanes.length >= CARD_IMPORT_LIMITS.lanes) return null;
      const ext = `l${this.lanes.length + 1}`;
      this.lanes.push({ext, name});
      entry = {base: name, parts: [ext], counts: [0]};
      this.laneByKey.set(key, entry);
    }
    const last = entry.parts.length - 1;
    if (entry.counts[last]! >= CARD_IMPORT_LIMITS.cardsPerLane) {
      if (this.lanes.length >= CARD_IMPORT_LIMITS.lanes) return null;
      const ext = `l${this.lanes.length + 1}`;
      this.lanes.push({ext, name: `${entry.base} (${entry.parts.length + 1})`});
      entry.parts.push(ext);
      entry.counts.push(0);
      this.warn.bump('lists_split');
    }
    entry.counts[entry.counts.length - 1]!++;
    return entry.parts[entry.parts.length - 1]!;
  }

  labelFor(rawName: string): string | null {
    const name = cut(clean(rawName).trim(), CARD_IMPORT_LIMITS.labelName);
    if (!name) return null;
    const key = nameKey(name);
    const found = this.labelByKey.get(key);
    if (found) return found;
    if (this.labels.length >= CARD_IMPORT_LIMITS.labels) {
      this.warn.bump('labels_over_limit');
      return null;
    }
    const ext = `b${this.labels.length + 1}`;
    this.labels.push({ext, name, color: GREY});
    this.labelByKey.set(key, ext);
    return ext;
  }

  /** Cleaned names (no emails), at most `peoplePerCard`; every kept name is remembered for the dry run. */
  people(raw: readonly string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const r of raw) {
      const name = cut(clean(r).trim().replace(/\s+/g, ' '), CARD_IMPORT_LIMITS.personName);
      if (!name) continue;
      if (looksLikeEmail(name)) {
        this.warn.bump('people_email_skipped');
        continue;
      }
      const key = nameKey(name);
      if (seen.has(key)) continue;
      if (out.length >= CARD_IMPORT_LIMITS.peoplePerCard) {
        this.warn.bump('people_over_limit');
        continue;
      }
      if (!this.names.has(key)) {
        if (this.names.size >= CARD_IMPORT_LIMITS.peopleTotal) {
          this.warn.bump('people_over_limit');
          continue;
        }
        this.names.set(key, name);
      }
      seen.add(key);
      out.push(name);
    }
    return out;
  }

  allPeople(): string[] {
    return [...this.names.values()];
  }
}

/** What the file reader left out before the plan: rows and columns past its limits. */
export type Unread = {rows: number; cols: number};

/** `shortened`: the cards (by ext) whose text was already cut; a card that has to shrink to fit joins them. */
export function finish(builder: Pick<PlanBuilder, 'lanes' | 'labels' | 'allPeople'>, cards: GenCard[], boardName: string, warn: Warnings, shortened: Set<string>, unread?: Unread): GenParseResult {
  if (cards.length === 0) return {ok: false, error: 'empty'};
  warn.bump('cards_over_limit', unread?.rows ?? 0);
  warn.bump('columns_over_limit', unread?.cols ?? 0);
  // Parents before their sub-cards, so a chunk never names a parent the server has not made yet.
  const ordered = [...cards.filter(c => c.parent === null), ...cards.filter(c => c.parent !== null)];
  const plan: GenPlan = {board: {name: cut(clean(boardName).trim(), CARD_IMPORT_LIMITS.name) || 'Imported board'}, lanes: builder.lanes, labels: builder.labels, cards: ordered.map(card => {
    const {comments, desc} = card;
    const fitted = fitGenCard({...card, comments: [...comments]});
    warn.bump('comments_too_big', comments.length - fitted.comments.length);
    if (fitted.desc.length < desc.length) shortened.add(card.ext);
    return fitted;
  })};
  warn.bump('text_shortened', shortened.size);
  return {ok: true, plan, summary: summarizeGen(plan, builder.allPeople().length), warnings: warn.list(), people: builder.allPeople()};
}

export function summarizeGen(plan: GenPlan, people: number): GenSummary {
  const perLane = new Map<string, number>();
  let comments = 0;
  let subCards = 0;
  for (const c of plan.cards) {
    perLane.set(c.lane, (perLane.get(c.lane) ?? 0) + 1);
    comments += c.comments.length;
    if (c.parent) subCards++;
  }
  return {
    boardName: plan.board.name,
    cards: plan.cards.length,
    lanes: plan.lanes.length,
    labels: plan.labels.length,
    subCards,
    comments,
    people,
    maxLaneCards: Math.max(0, ...perLane.values()),
  };
}

/** Drops comments from the end until the card fits `cardBytes`; last, shortens the description. */
export function fitGenCard(card: GenCard): GenCard {
  const max = CARD_IMPORT_LIMITS.cardBytes;
  while (jsonBytes(card) > max && card.comments.length) card.comments.pop();
  while (jsonBytes(card) > max && card.desc.length > 0) card.desc = cut(card.desc, Math.floor(card.desc.length / 2));
  return card;
}

/** Cards to send per lane: `{name, cards}` (the dry run checks an existing board's lists by name). */
export function laneCards(plan: GenPlan): {name: string; cards: number}[] {
  const counts = new Map<string, number>();
  for (const c of plan.cards) counts.set(c.lane, (counts.get(c.lane) ?? 0) + 1);
  return plan.lanes.map(l => ({name: l.name, cards: counts.get(l.ext) ?? 0}));
}

/** Packs cards, in order, into requests of at most `chunkCards` cards and `chunkBytes` bytes. */
export function chunkGenCards(cards: readonly GenCard[]): GenCard[][] {
  const chunks: GenCard[][] = [];
  let current: GenCard[] = [];
  let bytes = 0;
  for (const card of cards) {
    const size = jsonBytes(card) + 1;
    if (current.length && (current.length >= CARD_IMPORT_LIMITS.chunkCards || bytes + size > CARD_IMPORT_LIMITS.chunkBytes)) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(card);
    bytes += size;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/* ---------------------------------------------------------------------- CSV */

export const CSV_FIELDS = ['title', 'description', 'list', 'labels', 'due', 'priority', 'done', 'people'] as const;
export type CsvField = (typeof CSV_FIELDS)[number];
/** Lanefold field → column index, or null for "Not used". */
export type CsvMapping = Record<CsvField, number | null>;

const GUESS: Record<CsvField, RegExp> = {
  title: /^(title|name|summary|task|card|card name|subject|item)$/,
  description: /^(description|desc|details|notes?|body|content)$/,
  list: /^(list|lists|status|column|stage|state|lane|bucket|list name)$/,
  labels: /^(labels?|tags?|categor(y|ies))$/,
  due: /^(due|due date|due on|deadline|end date|date due)$/,
  priority: /^(priority|prio|importance)$/,
  done: /^(done|completed?|closed|finished|is done|checked)$/,
  people: /^(assignees?|assigned to|owners?|people|members?|responsible)$/,
};

export function guessMapping(header: readonly string[]): CsvMapping {
  const out = Object.fromEntries(CSV_FIELDS.map(f => [f, null])) as CsvMapping;
  const used = new Set<number>();
  for (const field of CSV_FIELDS) {
    const i = header.findIndex((h, idx) => !used.has(idx) && GUESS[field].test(h.trim().toLowerCase()));
    if (i >= 0) {
      out[field] = i;
      used.add(i);
    }
  }
  return out;
}

const splitList = (s: string): string[] => s.split(/[;,]/).map(x => x.trim()).filter(Boolean);

/** `rows[0]` is the header. */
export function planFromCsv(rows: readonly (readonly string[])[], mapping: CsvMapping, boardName: string, unread?: Unread): GenParseResult {
  if (mapping.title === null) return {ok: false, error: 'no_title'};
  const body = rows.slice(1);
  if (body.length === 0) return {ok: false, error: 'empty'};
  const warn = new Warnings();
  const builder = new PlanBuilder(warn);
  const cell = (row: readonly string[], f: CsvField) => (mapping[f] === null ? '' : (row[mapping[f]!] ?? ''));
  const order = mapping.due === null ? 'mdy' : detectDateOrder(body.map(r => cell(r, 'due')));
  // An empty list cell goes to the first list the file names ("To do" when it names none).
  const firstList = body.map(r => cell(r, 'list').trim()).find(Boolean) ?? '';
  const cards: GenCard[] = [];
  const shortened = new Set<string>();
  for (let r = 0; r < body.length; r++) {
    const row = body[r]!;
    const rawTitle = clean(cell(row, 'title')).trim();
    if (!rawTitle) {
      if (row.some(v => v.trim())) warn.bump('rows_no_title');
      continue;
    }
    if (cards.length >= CARD_IMPORT_LIMITS.cards) {
      warn.bump('cards_over_limit');
      continue;
    }
    const lane = builder.laneFor(cell(row, 'list').trim() || firstList);
    if (!lane) {
      warn.bump('lanes_over_limit');
      continue;
    }
    const title = cut(rawTitle, CARD_IMPORT_LIMITS.title);
    const rawDesc = clean(cell(row, 'description'));
    const desc = cut(rawDesc, CARD_IMPORT_LIMITS.desc);
    if (title.length < rawTitle.length || desc.length < rawDesc.length) shortened.add(`r${r + 2}`);
    const dueRaw = cell(row, 'due').trim();
    const due = dueRaw ? parseDay(dueRaw, order) : null;
    if (dueRaw && !due) warn.bump('due_unreadable');
    let priority = csvPriority(cell(row, 'priority'));
    if (priority === null) {
      warn.bump('priority_unknown');
      priority = 'none';
    }
    const labels = [...new Set(splitList(cell(row, 'labels')).map(n => builder.labelFor(n)).filter((x): x is string => x !== null))];
    cards.push({
      ext: `r${r + 2}`,
      lane,
      title,
      desc,
      due,
      done: isDoneWord(cell(row, 'done')),
      priority,
      labels,
      people: builder.people(splitList(cell(row, 'people'))),
      parent: null,
      comments: [],
    });
  }
  if (cards.length === 0) return {ok: false, error: 'empty'};
  return finish(builder, cards, boardName, warn, shortened, unread);
}

/* --------------------------------------------------------------------- Jira */

/** Column indexes by lower-cased header name (Jira repeats `Labels`, `Comment`, `Attachment`…). */
function columns(header: readonly string[]): Map<string, number[]> {
  const map = new Map<string, number[]>();
  header.forEach((h, i) => {
    const k = h.trim().toLowerCase();
    (map.get(k) ?? map.set(k, []).get(k)!).push(i);
  });
  return map;
}

export function isJiraHeader(header: readonly string[]): boolean {
  const cols = columns(header);
  return cols.has('summary') && cols.has('issue key');
}

/** Jira wiki markup to Markdown, only where simple (spec); everything else stays as it is. */
export function jiraToMarkdown(text: string): string {
  const out: string[] = [];
  /** The tag (`code` or `noformat`) of the block we are in. */
  let fenced: string | null = null;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    if (fenced) {
      const end = line.indexOf(`{${fenced}}`);
      if (end < 0) {
        out.push(line);
        continue;
      }
      if (line.slice(0, end).trim()) out.push(line.slice(0, end));
      out.push('```');
      const tail = line.slice(end + fenced.length + 2).trim();
      fenced = null;
      if (!tail) continue;
      // What follows the block on its line is ordinary text again (it may open another block).
      line = tail;
    }
    const open = /^\s*\{(code|noformat)(?::[^}]*)?\}\s*(.*)$/.exec(line);
    if (open) {
      out.push('```');
      fenced = open[1]!;
      // The rest of the line is read inside the block: it may close it there.
      if (open[2]) lines[i--] = open[2];
      continue;
    }
    line = line.replace(/\{color(?::[^}]*)?\}/g, '');
    let m = /^h([1-6])\.\s+(.*)$/.exec(line);
    if (m) line = `${'#'.repeat(Number(m[1]))} ${m[2]}`;
    else if ((m = /^(\*+)\s+(.*)$/.exec(line))) line = `${'  '.repeat(m[1]!.length - 1)}- ${m[2]}`;
    else if ((m = /^(#+)\s+(.*)$/.exec(line))) line = `${'  '.repeat(m[1]!.length - 1)}1. ${m[2]}`;
    else if ((m = /^bq\.\s+(.*)$/.exec(line))) line = `> ${m[1]}`;
    line = line
      .replace(/\{\{([^}]+)\}\}/g, '`$1`')
      .replace(/(^|[\s(])\*(\S(?:[^*\n]*\S)?)\*(?=$|[\s).,!?:;])/g, '$1**$2**')
      .replace(/(^|[\s(])_(\S(?:[^_\n]*\S)?)_(?=$|[\s).,!?:;])/g, '$1*$2*')
      .replace(/\[([^|\]\n]+)\|(https?:\/\/[^\]\s]+)\]/g, '[$1]($2)')
      .replace(/\[(https?:\/\/[^\]\s|]+)\]/g, '$1');
    out.push(line);
  }
  if (fenced) out.push('```');
  return out.join('\n');
}

/** A Jira comment author shown in the text: a readable name, never an account id or an email. */
export function jiraAuthor(raw: string): string {
  const v = clean(raw).trim();
  if (!v || looksLikeEmail(v) || /^[0-9a-f]{24}$/i.test(v) || /^\d+:[0-9a-f-]{8,}$/i.test(v) || /^(qm|ug):/i.test(v) || /^JIRAUSER\d+$/i.test(v)) return 'a Jira user';
  return cut(v, CARD_IMPORT_LIMITS.author);
}

/** A comment's text at its limit; `cut` when it was longer (the card is then counted as shortened). */
const shortText = (text: string): {text: string; cut?: true} =>
  text.length > CARD_IMPORT_LIMITS.commentText ? {text: cut(text, CARD_IMPORT_LIMITS.commentText), cut: true} : {text};

/** `date;author;text` (Jira's comment cells). The text may hold more semicolons. */
export function parseJiraComment(cellText: string): (ImpComment & {cut?: true}) | null {
  const v = clean(cellText).trim();
  if (!v) return null;
  const parts = v.split(';');
  if (parts.length >= 3) {
    const at = parseDay(parts[0]!, 'dmy');
    const text = parts.slice(2).join(';').trim();
    if (!text) return null;
    return {by: jiraAuthor(parts[1]!), at: at ? `${at}T00:00:00.000Z` : '', ...shortText(text)};
  }
  return {by: 'a Jira user', at: '', ...shortText(v)};
}

const DONE_STATUSES = new Set(['done', 'closed', 'resolved', 'complete', 'completed']);

/** `rows[0]` is Jira's header. */
export function planFromJira(rows: readonly (readonly string[])[], boardName: string, unread?: Unread): GenParseResult {
  const header = rows[0] ?? [];
  if (!isJiraHeader(header)) return {ok: false, error: 'not_jira'};
  const cols = columns(header);
  const first = (row: readonly string[], ...names: string[]): string => {
    for (const n of names) for (const i of cols.get(n) ?? []) if ((row[i] ?? '').trim()) return row[i]!;
    return '';
  };
  const all = (row: readonly string[], name: string): string[] => (cols.get(name) ?? []).map(i => row[i] ?? '').filter(v => v.trim());
  const body = rows.slice(1);
  if (body.length === 0) return {ok: false, error: 'empty'};
  const warn = new Warnings();
  const builder = new PlanBuilder(warn);
  const cards: GenCard[] = [];
  const extOfIssue = new Map<string, string>();
  const parentRef = new Map<string, string>();
  const seen = new Set<string>();
  const shortened = new Set<string>();
  let attachments = 0;
  for (let r = 0; r < body.length; r++) {
    const row = body[r]!;
    const rawTitle = clean(first(row, 'summary')).trim();
    if (!rawTitle) {
      if (row.some(v => v.trim())) warn.bump('rows_no_title');
      continue;
    }
    if (cards.length >= CARD_IMPORT_LIMITS.cards) {
      warn.bump('cards_over_limit');
      continue;
    }
    const key = first(row, 'issue key').trim();
    const ext = EXT_RE.test(key) ? key : `r${r + 2}`;
    if (seen.has(ext)) {
      warn.bump('duplicate_keys');
      continue;
    }
    const lane = builder.laneFor(first(row, 'status'));
    if (!lane) {
      warn.bump('lanes_over_limit');
      continue;
    }
    seen.add(ext);
    const issueId = first(row, 'issue id').trim();
    if (issueId) extOfIssue.set(`id:${issueId}`, ext);
    if (key) extOfIssue.set(`key:${key.toLowerCase()}`, ext);
    const parent = first(row, 'parent id', 'parent').trim();
    if (parent) parentRef.set(ext, parent);

    const title = cut(rawTitle, CARD_IMPORT_LIMITS.title);
    const reporter = clean(first(row, 'reporter')).trim();
    const footer = [key ? `Imported from Jira: ${cut(key, 64)}` : '', reporter && !looksLikeEmail(reporter) ? `Reporter: ${cut(reporter, CARD_IMPORT_LIMITS.personName)}` : '']
      .filter(Boolean)
      .join(' · ');
    const rawDesc = jiraToMarkdown(clean(first(row, 'description')));
    const room = CARD_IMPORT_LIMITS.desc - (footer ? footer.length + 6 : 0);
    const mainDesc = cut(rawDesc, Math.max(0, room));
    if (title.length < rawTitle.length || mainDesc.length < rawDesc.length) shortened.add(ext);
    const desc = footer ? (mainDesc ? `${mainDesc}\n\n---\n${footer}` : footer) : mainDesc;

    const dueRaw = first(row, 'due date', 'due').trim();
    const due = dueRaw ? parseDay(dueRaw, 'dmy') : null;
    if (dueRaw && !due) warn.bump('due_unreadable');
    let priority = jiraPriority(first(row, 'priority'));
    if (priority === null) {
      warn.bump('priority_unknown');
      priority = 'none';
    }
    const resolution = first(row, 'resolution').trim().toLowerCase();
    const category = first(row, 'status category').trim().toLowerCase();
    const status = first(row, 'status').trim().toLowerCase();
    const done = (resolution !== '' && resolution !== 'unresolved') || category === 'done' || DONE_STATUSES.has(status);
    const labels = [...new Set(all(row, 'labels').flatMap(v => v.split(/\s+/)).map(n => builder.labelFor(n)).filter((x): x is string => x !== null))];
    const commentCells = all(row, 'comment').map(parseJiraComment).filter(c => c !== null);
    warn.bump('comments_dropped', Math.max(0, commentCells.length - CARD_IMPORT_LIMITS.comments));
    const comments = commentCells.slice(0, CARD_IMPORT_LIMITS.comments);
    if (comments.some(c => c.cut)) shortened.add(ext);
    attachments += all(row, 'attachment').length;
    // Jira names may hold a comma ("Lopez, Ana"): one assignee per cell, never split.
    cards.push({ext, lane, title, desc, due, done, priority, labels, people: builder.people(all(row, 'assignee')), parent: null, comments: comments.map(({by, at, text}) => ({by, at, text}))});
  }
  warn.bump('attachments_skipped', attachments);
  // Sub-tasks: one level. A parent outside the file, or a parent that itself has a parent, leaves a plain card.
  const resolve = (ref: string) => extOfIssue.get(`id:${ref}`) ?? extOfIssue.get(`key:${ref.toLowerCase()}`);
  const parentOf = new Map<string, string>();
  for (const [child, ref] of parentRef) {
    const p = resolve(ref);
    if (!p || p === child) warn.bump('parent_missing');
    else parentOf.set(child, p);
  }
  for (const card of cards) {
    const p = parentOf.get(card.ext);
    if (!p) continue;
    if (parentOf.has(p)) warn.bump('subtask_depth');
    else card.parent = p;
  }
  if (cards.length === 0) return {ok: false, error: 'empty'};
  return finish(builder, cards, boardName, warn, shortened, unread);
}

/* ------------------------------------------------- strict check (the server) */

const bad = (field: string): {ok: false; field: string} => ({ok: false, field});
const okStr = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && v.length >= min && v.length <= max && !/\u0000/.test(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One person name as the server takes it: trimmed, 1 to 80 characters, never an email. */
export const okPersonName = (v: unknown): v is string => okStr(v, 1, CARD_IMPORT_LIMITS.personName) && v.trim() === v && !looksLikeEmail(v);

export function checkPeople(v: unknown, max: number = CARD_IMPORT_LIMITS.peopleTotal): Checked<string[]> {
  if (!Array.isArray(v) || v.length > max || !v.every(okPersonName)) return bad('people');
  return {ok: true, value: [...new Map(v.map(n => [nameKey(n), n])).values()]};
}

/** One card of a chunk, exactly as `planFromCsv` / `planFromJira` make it. Anything else is refused, never repaired. */
export function checkGenCard(raw: unknown): Checked<GenCard> {
  if (!isObj(raw)) return bad('cards');
  const L = CARD_IMPORT_LIMITS;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!okStr(raw.ext, 1, L.ext) || !EXT_RE.test(raw.ext)) return bad('cards.ext');
  if (!okStr(raw.lane, 1, L.ext) || !EXT_RE.test(raw.lane)) return bad('cards.lane');
  if (!okStr(title, 1, L.title)) return bad('cards.title');
  if (typeof raw.desc !== 'string' || raw.desc.length > L.desc || /\u0000/.test(raw.desc)) return bad('cards.desc');
  let due: string | null = null;
  if (raw.due !== null) {
    if (typeof raw.due !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.due)) return bad('cards.due');
    const d = new Date(`${raw.due}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw.due) return bad('cards.due');
    due = raw.due;
  }
  if (typeof raw.done !== 'boolean') return bad('cards.done');
  if (typeof raw.priority !== 'string' || !(PRIORITIES as readonly string[]).includes(raw.priority)) return bad('cards.priority');
  if (!Array.isArray(raw.labels) || raw.labels.length > L.labels || !raw.labels.every(x => typeof x === 'string' && EXT_RE.test(x))) return bad('cards.labels');
  const people = checkPeople(raw.people, L.peoplePerCard);
  if (!people.ok) return bad('cards.people');
  if (raw.parent !== null && (!okStr(raw.parent, 1, L.ext) || !EXT_RE.test(raw.parent) || raw.parent === raw.ext)) return bad('cards.parent');
  if (!Array.isArray(raw.comments) || raw.comments.length > L.comments) return bad('cards.comments');
  const comments: ImpComment[] = [];
  for (const c of raw.comments) {
    if (!isObj(c) || !okStr(c.by, 1, L.author) || looksLikeEmail(c.by) || !okStr(c.text, 1, L.commentText) || typeof c.at !== 'string' || c.at.length > 30) return bad('cards.comments');
    if (c.at !== '' && Number.isNaN(Date.parse(c.at))) return bad('cards.comments');
    comments.push({by: c.by, at: c.at, text: c.text});
  }
  return {
    ok: true,
    value: {
      ext: raw.ext,
      lane: raw.lane,
      title,
      desc: raw.desc,
      due,
      done: raw.done,
      priority: raw.priority as Priority,
      labels: [...new Set(raw.labels as string[])],
      people: people.value,
      parent: raw.parent as string | null,
      comments,
    },
  };
}
