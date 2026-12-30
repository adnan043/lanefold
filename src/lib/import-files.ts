/**
 * Attachment files in an import (roadmap item 20, docs/product/features/import-export-files.md). PURE: which files of a
 * ZIP belong to which imported card, their type, their idempotency key. The browser uploads them through the normal
 * attachment path; the server's rules (card-detail.ts `uploadInput`) decide again.
 *
 *   Lanefold ZIP: the workspace JSON names each file's `zipPath`: matched by path, exactly.
 *   Trello / Jira: matched by FILE NAME, case-insensitively. A name that belongs to two or more cards is ambiguous and
 *   skipped (never guessed); a name nobody has is unmatched and skipped.
 */

import type {Skipped, ZipFile} from './zip-read';

export const FILE_IMPORT_LIMITS = {
  files: 5_000,
  totalBytes: 5 * 1024 ** 3,
  parallel: 3,
  /** A file key: `f` + 16 hex characters. */
  keyPattern: /^f[0-9a-f]{16}$/,
} as const;

/**
 * The attachment types this app takes, by extension (a ZIP entry has no declared type). SVG, HTML and script are never
 * here: card-detail.ts refuses them as attachments. The server checks again; the platform checks the stored bytes.
 */
const TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** The type of a file from its name, or null when it cannot be attached. `declared` (a Lanefold export's) wins when it agrees. */
export function fileType(name: string, declared?: string | null): string | null {
  const dot = name.lastIndexOf('.');
  const byExt = dot > 0 ? (TYPES[name.slice(dot + 1).toLowerCase()] ?? null) : null;
  const want = (declared ?? '').toLowerCase().split(';')[0]!.trim();
  if (want && Object.values(TYPES).includes(want) && (!byExt || byExt === want)) return want;
  return byExt;
}

/** A stable per-file key (FNV-1a, two lanes = 64 bits) for the server's `(import_id, import_file)` unique index. */
export function fileKey(cardExt: string, path: string): string {
  const text = `${cardExt}\n${path}`;
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193 + 0x100) >>> 0;
  }
  return `f${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

/** One attachment the export file names: the card it belongs to, and either its ZIP path or its candidate file names. */
export type FileRef = {ext: string; path?: string; names?: string[]; url?: string; type?: string | null};
export type FileMatch = {file: ZipFile; ext: string; key: string; type: string; url?: string};
export type MatchResult = {matched: FileMatch[]; skipped: Skipped[]; bytes: number};

const nameKey = (s: string) => s.normalize('NFC').trim().toLowerCase();

/** The last part of a URL's path, decoded (`.../download/My%20file.png` → `My file.png`), or ''. */
export function urlFileName(url: string): string {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
    return decodeURIComponent(last);
  } catch {
    return '';
  }
}

/**
 * Matches the ZIP's files to the cards. `refs` from `trelloFileRefs`, `jiraFileRefs` or the Lanefold plan. Files over
 * `maxFileBytes`, of a type that cannot be attached, unmatched or ambiguous are skipped with the reason. The totals cap
 * (`FILE_IMPORT_LIMITS`) is the caller's: `zipContents` already refused a ZIP past it.
 */
export function matchFiles(files: readonly ZipFile[], refs: readonly FileRef[], maxFileBytes: number): MatchResult {
  const byPath = new Map<string, FileRef>();
  const byName = new Map<string, FileRef[]>();
  for (const r of refs) {
    if (r.path) byPath.set(r.path, r);
    for (const n of r.names ?? []) {
      const k = nameKey(n);
      if (!k) continue;
      const list = byName.get(k) ?? byName.set(k, []).get(k)!;
      if (!list.some(x => x.ext === r.ext && x.url === r.url)) list.push(r);
    }
  }
  const matched: FileMatch[] = [];
  const skipped: Skipped[] = [];
  let bytes = 0;
  for (const file of files) {
    let ref = byPath.get(file.path);
    if (!ref) {
      const list = byName.get(nameKey(file.name)) ?? [];
      const cards = new Set(list.map(r => r.ext));
      if (cards.size > 1) {
        skipped.push({path: file.path, reason: 'ambiguous'});
        continue;
      }
      ref = list[0];
    }
    if (!ref) {
      skipped.push({path: file.path, reason: 'unmatched'});
      continue;
    }
    const type = fileType(file.name, ref.type);
    if (!type) {
      skipped.push({path: file.path, reason: 'type'});
      continue;
    }
    if (file.size > maxFileBytes) {
      skipped.push({path: file.path, reason: 'too_large'});
      continue;
    }
    matched.push({file, ext: ref.ext, key: fileKey(ref.ext, file.path), type, ...(ref.url ? {url: ref.url} : {})});
    bytes += file.size;
  }
  return {matched, skipped, bytes};
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The URL as the Trello plan keeps it (`new URL().toString()`, 500 characters), so a replaced link is found. */
function normalUrl(raw: string): string {
  try {
    return new URL(raw).toString().slice(0, 500);
  } catch {
    return '';
  }
}

/**
 * Trello: the files Trello hosted (`isUpload`), per card of the plan (`cardExts`), with the names a downloaded copy
 * may carry: the attachment's name, its `fileName`, and the last part of its URL.
 */
export function trelloFileRefs(json: unknown, cardExts: ReadonlySet<string>): FileRef[] {
  if (!isObj(json) || !Array.isArray(json.cards)) return [];
  const out: FileRef[] = [];
  for (const card of json.cards) {
    if (!isObj(card) || !cardExts.has(str(card.id)) || !Array.isArray(card.attachments)) continue;
    for (const a of card.attachments) {
      if (!isObj(a) || a.isUpload !== true) continue;
      const url = normalUrl(str(a.url));
      const names = [str(a.name), str(a.fileName), url ? urlFileName(url) : ''].map(s => s.trim()).filter(Boolean);
      if (names.length) out.push({ext: str(card.id), names: [...new Set(names)], ...(url ? {url} : {})});
    }
  }
  return out;
}

/**
 * Jira: the file name in each `Attachment` cell, per card ext (the same ext `planFromJira` gives: the issue key, or
 * `r<row>`). A cell is `date;author;file name;url`; a file name may itself hold `;`, so it is everything between the
 * author and the URL. A cell with no such shape uses the URL's last part.
 */
export function jiraAttachmentName(cell: string): string {
  const parts = cell.split(';');
  const last = parts[parts.length - 1]?.trim() ?? '';
  const isUrl = /^https?:\/\//i.test(last);
  if (parts.length >= 4 && isUrl) return parts.slice(2, -1).join(';').trim();
  if (isUrl) return urlFileName(last);
  return cell.includes(';') ? '' : cell.trim();
}

export function jiraFileRefs(rows: readonly (readonly string[])[], cardExts: ReadonlySet<string>): FileRef[] {
  const header = (rows[0] ?? []).map(h => h.trim().toLowerCase());
  const keyCol = header.indexOf('issue key');
  const attachCols = header.flatMap((h, i) => (h === 'attachment' ? [i] : []));
  if (!attachCols.length) return [];
  const out: FileRef[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]!;
    const key = keyCol >= 0 ? (row[keyCol] ?? '').trim() : '';
    const ext = /^[A-Za-z0-9_-]{1,64}$/.test(key) ? key : `r${r + 1}`;
    if (!cardExts.has(ext)) continue;
    const names = attachCols.map(i => jiraAttachmentName(row[i] ?? '')).filter(Boolean);
    for (const name of new Set(names)) out.push({ext, names: [name]});
  }
  return out;
}

/** Trello: a matched file replaces the link Trello would otherwise get (the link needs a Trello sign-in). */
export function dropReplacedLinks<C extends {ext: string; links: {url: string}[]}>(cards: readonly C[], matched: readonly FileMatch[]): C[] {
  const replaced = new Set(matched.flatMap(m => (m.url ? [`${m.ext}\n${m.url}`] : [])));
  if (!replaced.size) return [...cards];
  return cards.map(c => ({...c, links: c.links.filter(l => !replaced.has(`${c.ext}\n${l.url}`))}));
}
