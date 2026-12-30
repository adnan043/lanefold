/**
 * Where a file sits in "Download with files" (roadmap item 20, docs/product/features/import-export-files.md). PURE: the
 * export job (src/server/workspace-export.ts) writes each file attachment's `zipPath` into the workspace JSON with
 * these functions, and the browser builds the ZIP with the very same ones, in the same order, so the two always agree.
 *
 *   files/<board>/<card number>-<card title>/<file name>
 *
 * Every segment is safe on Windows, macOS and Linux and inside a ZIP: no path separators, no characters Windows
 * refuses, no control characters, no `@` (an address never becomes a folder name), no leading dot (hidden files), no
 * trailing dot or space, no device names (CON, NUL, COM1...), and a length cap that keeps the extension.
 */

export const ZIP_PATH_LIMITS = {folder: 60, file: 100} as const;

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

function cutCodePoints(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join('');
}

/** One path segment, `fallback` when nothing safe is left. */
export function safeSegment(raw: string, max: number = ZIP_PATH_LIMITS.folder, fallback = 'untitled'): string {
  let s = String(raw ?? '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/[/\\:*?"<>|@]/g, '_')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');
  s = cutCodePoints(s, max).replace(/[.\s]+$/, '');
  if (!s || RESERVED.test(s)) s = s ? `_${s}` : fallback;
  return cutCodePoints(s, max);
}

/** A file name: the extension (up to 10 characters) survives the length cap. */
export function safeFileName(raw: string, max: number = ZIP_PATH_LIMITS.file): string {
  const whole = safeSegment(raw, 1000, 'file');
  const dot = whole.lastIndexOf('.');
  const ext = dot > 0 && whole.length - dot <= 11 ? whole.slice(dot) : '';
  const stem = ext ? whole.slice(0, dot) : whole;
  const keep = Math.max(1, max - Array.from(ext).length);
  const short = cutCodePoints(stem, keep).replace(/[.\s]+$/, '') || 'file';
  return RESERVED.test(short) ? `_${short}${ext}` : `${short}${ext}`;
}

/** `name (2).ext`, `name (3).ext`... the first free one in `used` (lower-cased keys: Windows and macOS ignore case). */
export function uniqueName(name: string, used: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

/** Board folder names, in board order: the same name twice becomes `name (2)`. */
export class BoardFolders {
  private used = new Set<string>();
  private byId = new Map<number, string>();
  add(id: number, name: string): string {
    const known = this.byId.get(id);
    if (known) return known;
    const folder = uniqueName(safeSegment(name, ZIP_PATH_LIMITS.folder, 'board'), this.used);
    this.byId.set(id, folder);
    return folder;
  }
  get(id: number): string | undefined {
    return this.byId.get(id);
  }
}

/** `12-Fix the login`: the card number keeps folders unique on a board; a card without a number uses `c<id>`. */
export function cardFolder(card: {id: number; number: number | null; title: string}): string {
  const lead = card.number !== null && card.number !== undefined ? String(card.number) : `c${card.id}`;
  return safeSegment(`${lead}-${card.title}`, ZIP_PATH_LIMITS.folder, lead);
}

/**
 * The ZIP paths of one card's file attachments, in order: `files/<board>/<card>/<file>`, a repeated file name on the
 * card becomes `name (2).ext`.
 */
export function cardFilePaths(boardFolder: string, card: {id: number; number: number | null; title: string}, names: readonly string[]): string[] {
  const used = new Set<string>();
  const folder = cardFolder(card);
  return names.map(n => `files/${boardFolder}/${folder}/${uniqueName(safeFileName(n), used)}`);
}

/** The CSV of one board in the ZIP. */
export const boardCsvPath = (boardFolder: string): string => `boards/${boardFolder}.csv`;
