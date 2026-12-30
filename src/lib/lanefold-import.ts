/**
 * One board of a Lanefold "Download with files" ZIP, back into Lanefold (roadmap item 20,
 * docs/product/features/import-export-files.md). PURE. The ZIP's `workspace.json` (`lanefold.workspace.v1`, written by
 * src/server/workspace-export.ts) is untrusted input like any export: every string is cleaned and capped, and the plan
 * goes through item 18's CSV/Jira machinery (source `lanefold`), whose server re-checks every card (`checkGenCard`).
 *
 * Brought back: lists in board order (archived lists left out), labels with their colours, cards (title, description,
 * due date, priority, done, labels, assignees by NAME, one level of sub-cards, comments as "Originally by ..."), and
 * each file attachment's ZIP path. Not brought back: archived cards, checklists, custom fields, flows, card links,
 * mirrors, start dates, votes (warnings say so).
 */

import {CARD_IMPORT_LIMITS, clean, cut, finish, looksLikeEmail, nameKey, PRIORITIES, Warnings, type GenCard, type GenParseResult, type Priority} from './card-import';
import type {FileRef} from './import-files';
import type {ImpLabel, ImpLane} from './trello-import';

export const WORKSPACE_FORMAT = 'lanefold.workspace.v1';
/** The JSON in the ZIP: the export job stops at 30 MB; a little room for older or hand-edited files. */
export const WORKSPACE_JSON_MAX = 40 * 1024 * 1024;
export const WORKSPACE_JSON_PATH = 'workspace.json';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);

export type WorkspaceBoard = {id: number; name: string; archived: boolean; cards: number; files: number; fileBytes: number};
export type Workspace = {name: string; truncated: boolean; boards: WorkspaceBoard[]; raw: Obj};

/** The boards of a workspace export, or null when the JSON is not one. */
export function readWorkspace(json: unknown): Workspace | null {
  if (!isObj(json) || json.format !== WORKSPACE_FORMAT || !Array.isArray(json.boards) || !Array.isArray(json.cards)) return null;
  const counts = new Map<number, {cards: number; files: number; fileBytes: number}>();
  for (const c of json.cards) {
    if (!isObj(c)) continue;
    const board = int(c.board);
    if (board === null) continue;
    const n = counts.get(board) ?? counts.set(board, {cards: 0, files: 0, fileBytes: 0}).get(board)!;
    n.cards++;
    for (const a of arr(c.attachments)) {
      if (isObj(a) && typeof a.zipPath === 'string') {
        n.files++;
        n.fileBytes += int(a.size) ?? 0;
      }
    }
  }
  const boards: WorkspaceBoard[] = [];
  for (const b of json.boards) {
    const id = isObj(b) ? int(b.id) : null;
    if (!isObj(b) || id === null) continue;
    const n = counts.get(id) ?? {cards: 0, files: 0, fileBytes: 0};
    boards.push({id, name: cut(clean(str(b.name)).trim(), CARD_IMPORT_LIMITS.name) || 'Board', archived: b.archived === true, ...n});
  }
  const ws = isObj(json.workspace) ? json.workspace : {};
  return {name: cut(clean(str(ws.name)).trim(), 80), truncated: json.truncated === true, boards, raw: json};
}

const HEX = /^#[0-9A-F]{6}$/;
const GREY = '#8B8F97';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** One person name as the import sends it, or null (empty, the export's `Member` placeholder, or an address). */
function personName(raw: unknown): string | null {
  const name = cut(clean(str(raw)).trim().replace(/\s+/g, ' '), CARD_IMPORT_LIMITS.personName);
  if (!name || name === 'Member' || looksLikeEmail(name)) return null;
  return name;
}

export type LanefoldPlan = GenParseResult & {files?: FileRef[]};

/** The plan for ONE board of the workspace JSON, and the files its cards carry (`zipPath`). */
export function planFromLanefold(ws: Workspace, boardId: number, boardName: string): LanefoldPlan {
  const json = ws.raw;
  const board = arr(json.boards).find(b => isObj(b) && b.id === boardId) as Obj | undefined;
  if (!board) return {ok: false, error: 'empty'};
  const warn = new Warnings();
  const L = CARD_IMPORT_LIMITS;

  // Lists: open lists in board order, capped. Cards of an archived list are left out with the archived cards.
  const lanes: ImpLane[] = [];
  const laneOf = new Map<number, string>();
  const archivedLists = new Set<number>();
  for (const l of arr(board.lists)) {
    const id = isObj(l) ? int(l.id) : null;
    if (!isObj(l) || id === null) continue;
    if (l.archived === true) {
      archivedLists.add(id);
      continue;
    }
    if (lanes.length >= L.lanes) continue;
    const ext = `l${id}`;
    lanes.push({ext, name: cut(clean(str(l.name)).trim(), L.laneName) || '(untitled)'});
    laneOf.set(id, ext);
  }

  // Labels with their colours, capped; matched by name on the card (the export writes label names).
  const labels: ImpLabel[] = [];
  const labelOf = new Map<string, string>();
  for (const l of arr(board.labels)) {
    const id = isObj(l) ? int(l.id) : null;
    if (!isObj(l) || id === null) continue;
    const name = cut(clean(str(l.name)).trim(), L.labelName);
    if (!name || labelOf.has(nameKey(name))) continue;
    if (labels.length >= L.labels) {
      warn.bump('labels_over_limit');
      continue;
    }
    const color = str(l.color).toUpperCase();
    const ext = `t${id}`;
    labels.push({ext, name, color: HEX.test(color) ? color : GREY});
    labelOf.set(nameKey(name), ext);
  }

  const people = new Map<string, string>();
  const cards: GenCard[] = [];
  const files: FileRef[] = [];
  const perLane = new Map<string, number>();
  const parentOf = new Map<string, number>();
  const shortened = new Set<string>();
  let lanesDropped = 0;
  for (const c of arr(json.cards)) {
    if (!isObj(c) || c.board !== boardId) continue;
    const id = int(c.id);
    const list = int(c.list);
    if (id === null) continue;
    if (c.archived === true || (list !== null && archivedLists.has(list))) {
      warn.bump('archived_skipped');
      continue;
    }
    const lane = list === null ? undefined : laneOf.get(list);
    if (!lane) {
      lanesDropped++;
      continue;
    }
    if (cards.length >= L.cards || (perLane.get(lane) ?? 0) >= L.cardsPerLane) {
      warn.bump('cards_over_limit');
      continue;
    }
    perLane.set(lane, (perLane.get(lane) ?? 0) + 1);
    const ext = `c${id}`;
    const rawTitle = clean(str(c.title)).trim();
    const title = cut(rawTitle, L.title) || '(untitled)';
    const rawDesc = clean(str(c.description));
    const desc = cut(rawDesc, L.desc);
    if (title.length < rawTitle.length || desc.length < rawDesc.length) shortened.add(ext);
    const dueRaw = str(c.dueDate);
    const priority: Priority = (PRIORITIES as readonly string[]).includes(str(c.priority)) ? (str(c.priority) as Priority) : 'none';

    const cardPeople: string[] = [];
    for (const a of arr(c.assignees)) {
      const name = personName(a);
      if (!name || cardPeople.some(n => nameKey(n) === nameKey(name))) continue;
      if (cardPeople.length >= L.peoplePerCard || (!people.has(nameKey(name)) && people.size >= L.peopleTotal)) {
        warn.bump('people_over_limit');
        continue;
      }
      people.set(nameKey(name), name);
      cardPeople.push(name);
    }

    const commentRows = arr(c.comments).filter(isObj);
    warn.bump('comments_dropped', Math.max(0, commentRows.length - L.comments));
    const comments = commentRows.slice(0, L.comments).flatMap(cm => {
      const text = cut(clean(str(cm.text)).trim(), L.commentText);
      if (!text) return [];
      const at = str(cm.createdAt);
      return [{by: personName(cm.author) ?? 'a Lanefold user', at: at.length <= 30 && !Number.isNaN(Date.parse(at)) ? at : '', text}];
    });
    if (arr(c.checklists).length) warn.bump('checklists_skipped');

    const parent = int(c.parent);
    if (parent !== null) parentOf.set(ext, parent);
    cards.push({
      ext,
      lane,
      title,
      desc,
      due: DAY.test(dueRaw) ? dueRaw : null,
      done: c.completed === true,
      priority,
      labels: [...new Set(arr(c.labels).flatMap(n => labelOf.get(nameKey(str(n))) ?? []))],
      people: cardPeople,
      parent: null,
      comments,
    });
    for (const a of arr(c.attachments)) {
      // Only a path the export wrote: under files/, no `..` (the JSON may have been edited; the ZIP reader refuses those anyway).
      if (!isObj(a) || typeof a.zipPath !== 'string' || !a.zipPath.startsWith('files/') || a.zipPath.split('/').some(s => s === '..' || s === '.' || s === '')) continue;
      files.push({ext, path: a.zipPath, type: str(a.type) || null});
    }
  }
  warn.bump('lanes_over_limit', lanesDropped);

  // Sub-cards: one level, both cards in this import.
  const kept = new Set(cards.map(c => c.ext));
  for (const card of cards) {
    const p = parentOf.get(card.ext);
    if (p === undefined) continue;
    const pExt = `c${p}`;
    if (!kept.has(pExt) || pExt === card.ext) warn.bump('parent_missing');
    else if (parentOf.has(pExt) && kept.has(`c${parentOf.get(pExt)}`)) warn.bump('subtask_depth');
    else card.parent = pExt;
  }

  const builder = {lanes, labels, allPeople: () => [...people.values()]};
  const result = finish(builder, cards, boardName, warn, shortened);
  if (!result.ok) return result;
  const keptAfter = new Set(result.plan.cards.map(c => c.ext));
  return {...result, files: files.filter(f => keptAfter.has(f.ext))};
}
