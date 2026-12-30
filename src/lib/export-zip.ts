/**
 * What goes into "Download with files" (roadmap item 20, docs/product/features/import-export-files.md). PURE: the
 * workspace JSON in, the ZIP's layout out. The browser fetches the bytes and writes the ZIP (src/app/settings/).
 *
 *   workspace.json                                   the finished export, byte for byte
 *   boards/<board>.csv                               one per board, the board CSV export's columns, formula-safe
 *   files/<board>/<card number>-<card title>/<file>  every file attachment the JSON lists (`id` + `zipPath`)
 *   files-skipped.txt                                files that could not be fetched, when there are any
 *
 * Names that look like an email address never reach the CSV (the job already writes `Member`; this checks again).
 */

import {looksLikeEmail} from './card-import';
import {CSV_COLUMNS, csvRow} from './export-format';
import {boardCsvPath, BoardFolders} from './zip-paths';

export const EXPORT_ZIP_LIMITS = {
  /** A part built in memory (browsers without a save dialog). */
  memoryPartBytes: 1024 ** 3,
  /** A part streamed to disk: fflate writes no ZIP64, so a part stays under 4 GB with room for headers. */
  streamPartBytes: 3.5 * 1024 ** 3,
  /** Links asked for at a time (the route takes up to 20). */
  linkBatch: 20,
  parallel: 3,
} as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);

export type ExportFile = {id: number; path: string; size: number};
export type ExportCsv = {path: string; text: string};
export type ExportLayout = {
  ok: true;
  csvs: ExportCsv[];
  files: ExportFile[];
  bytes: number;
  truncated: boolean;
  /** File attachments without `id`/`zipPath`: an export made before item 20. */
  legacy: number;
};

const person = (v: unknown): string => {
  const s = str(v);
  return !s || looksLikeEmail(s) ? 'Member' : s;
};

/** The ZIP's layout from the workspace JSON (`lanefold.workspace.v1`), or null when it is not one. */
export function exportLayout(json: unknown): ExportLayout | null {
  if (!isObj(json) || json.format !== 'lanefold.workspace.v1' || !Array.isArray(json.boards) || !Array.isArray(json.cards)) return null;
  const folders = new BoardFolders();
  const boards = new Map<number, {folder: string; lanes: Map<number, {name: string; order: number}>; rows: Obj[]}>();
  for (const b of json.boards) {
    const id = isObj(b) ? int(b.id) : null;
    if (!isObj(b) || id === null) continue;
    const lanes = new Map<number, {name: string; order: number}>();
    arr(b.lists).forEach((l, order) => {
      const lid = isObj(l) ? int(l.id) : null;
      if (isObj(l) && lid !== null) lanes.set(lid, {name: str(l.name), order});
    });
    boards.set(id, {folder: folders.add(id, str(b.name)), lanes, rows: []});
  }
  const files: ExportFile[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  let legacy = 0;
  for (const c of json.cards) {
    if (!isObj(c)) continue;
    const board = boards.get(int(c.board) ?? -1);
    if (!board) continue;
    board.rows.push(c);
    for (const a of arr(c.attachments)) {
      if (!isObj(a) || typeof a.url === 'string') continue;
      const id = int(a.id);
      const path = str(a.zipPath);
      // Only paths under files/ that the job wrote: never `..`, never outside the folder (the JSON could be edited).
      if (id === null || !path.startsWith('files/') || path.split('/').some(s => s === '..' || s === '' || s === '.')) {
        legacy++;
        continue;
      }
      if (seen.has(path.toLowerCase())) continue;
      seen.add(path.toLowerCase());
      const size = Math.max(0, int(a.size) ?? 0);
      files.push({id, path, size});
      bytes += size;
    }
  }
  const csvs: ExportCsv[] = [];
  for (const b of boards.values()) {
    const order = (c: Obj) => b.lanes.get(int(c.list) ?? -1)?.order ?? Number.MAX_SAFE_INTEGER;
    const rows = [...b.rows].sort((x, y) => order(x) - order(y) || (int(x.id) ?? 0) - (int(y.id) ?? 0));
    csvs.push({path: boardCsvPath(b.folder), text: boardCsv(rows, b.lanes)});
  }
  return {ok: true, csvs, files, bytes, truncated: json.truncated === true, legacy};
}

/** One board's CSV: the columns and cells of the board CSV export (`GET /boards/:id/export.csv`), with a BOM. */
export function boardCsv(cards: readonly Obj[], lanes: ReadonlyMap<number, {name: string}>): string {
  let out = `\ufeff${csvRow(CSV_COLUMNS)}`;
  for (const c of cards) {
    const lists = arr(c.checklists).filter(isObj);
    const items = lists.flatMap(cl => arr(cl.items).filter(isObj));
    out += csvRow([
      lanes.get(int(c.list) ?? -1)?.name ?? '',
      int(c.id) ?? '',
      str(c.title),
      str(c.description),
      arr(c.labels).map(str).join('; '),
      str(c.priority),
      arr(c.assignees).map(person).join('; '),
      str(c.startDate),
      str(c.dueDate),
      c.completed === true ? 'yes' : 'no',
      c.archived === true ? 'yes' : 'no',
      items.filter(i => i.done === true).length,
      items.length,
      arr(c.comments).length,
      arr(c.attachments)
        .filter(isObj)
        .map(a => str(a.url) || str(a.name))
        .join('; '),
      str(c.createdAt),
      int(c.number) ?? '',
    ]);
  }
  return out;
}

/**
 * Files split into ZIP parts of at most `maxPartBytes` (`firstBytes`: what part 1 already holds, the JSON and the CSVs).
 * A file larger than a part gets a part of its own.
 */
export function splitParts(files: readonly ExportFile[], firstBytes: number, maxPartBytes: number): ExportFile[][] {
  const parts: ExportFile[][] = [[]];
  let used = firstBytes;
  for (const f of files) {
    const current = parts[parts.length - 1]!;
    const hasContent = current.length > 0 || (parts.length === 1 && firstBytes > 0);
    if (hasContent && used + f.size > maxPartBytes) {
      parts.push([]);
      used = 0;
    }
    parts[parts.length - 1]!.push(f);
    used += f.size;
  }
  return parts;
}

/** The text of `files-skipped.txt`: one line per file, its ZIP path and why. */
export function skippedText(skipped: readonly {path: string; reason: string}[]): string {
  return `Files that could not be added to this download (path, reason):\r\n${skipped.map(s => `${s.path}\t${s.reason}`).join('\r\n')}\r\n`;
}

/** `lanefold-acme-2026-12-30.zip`, `...-part-2.zip`. */
export function zipName(base: string, part: number, parts: number): string {
  return parts > 1 ? `${base}-part-${part}.zip` : `${base}.zip`;
}
