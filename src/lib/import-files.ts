/**
 * Attachment files in an import (roadmap item 20, docs/product/features/import-export-files.md). PURE: which files of a
 * ZIP belong to which imported card, their type, their idempotency key. The browser uploads them through the normal
 * attachment path; the server's rules (card-detail.ts `uploadInput`) decide again.
 *
 *   Lanefold ZIP: the workspace JSON names each file's `zipPath`: matched by path, exactly.
 *   Trello (roadmap item 22): by attachment id, card folder, name + size, then unique name (`matchFiles`).
 *   Jira: by FILE NAME, case-insensitively. A file that could belong to two or more cards is ambiguous and skipped
 *   (never guessed); a name nobody has is unmatched and skipped.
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

/**
 * One attachment the export file names: the card it belongs to, and either its ZIP path or its candidate file names.
 * Trello adds what a Premium export's folders may carry: the attachment id, its size, and the card's id, short link,
 * number and name (any of which may name the card's folder).
 */
export type FileRef = {
  ext: string;
  path?: string;
  names?: string[];
  url?: string;
  type?: string | null;
  attId?: string;
  bytes?: number;
  card?: {shortLink?: string; idShort?: number; name?: string};
};
/** How a file was matched, strongest first: the exact path, the attachment id, the card's folder, name and size, a unique name. */
export type MatchHow = 'path' | 'id' | 'folder' | 'size' | 'name';
export type FileMatch = {file: ZipFile; ext: string; key: string; type: string; url?: string; how: MatchHow};
/** `ambiguous`: file names that could belong to more than one card, with how many files carry each (shown in words). */
export type MatchResult = {matched: FileMatch[]; skipped: Skipped[]; bytes: number; by: Record<MatchHow, number>; ambiguous: {name: string; files: number}[]};

const nameKey = (s: string) => s.normalize('NFC').trim().toLowerCase();
/** A folder-name form: lower case, accents dropped, every run of other characters one `-` ("Fix login!" → `fix-login`). */
export const slugKey = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
const HEX24 = /[0-9a-f]{24}/gi;

/** The last part of a URL's path, decoded (`.../download/My%20file.png` → `My file.png`), or ''. */
export function urlFileName(url: string): string {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
    return decodeURIComponent(last);
  } catch {
    return '';
  }
}

/** The keys a card's folder may be named by, with their strength (2: id or short link, 1: number + name, 0: name). */
function folderKeys(r: FileRef): [string, number][] {
  const out: [string, number][] = [[r.ext.toLowerCase(), 2]];
  const c = r.card;
  if (!c) return out;
  if (c.shortLink) out.push([c.shortLink.toLowerCase(), 2]);
  const slug = c.name ? slugKey(c.name) : '';
  if (slug && typeof c.idShort === 'number') out.push([`${c.idShort}-${slug}`, 1]);
  if (slug) out.push([slug, 0]);
  return out;
}

/**
 * Matches the ZIP's files to the cards, each file to at most one attachment and each attachment to at most one file.
 * `refs` from `trelloFileRefs`, `jiraFileRefs` or the Lanefold plan. In order, each pass taking only what is left:
 *   1. the exact ZIP path (a Lanefold export names it);
 *   2. the attachment id (24 hex characters) in the path: `<id>/a.png`, `<id>-a.png`, `attachments/<id>_a.png`;
 *   3. a folder naming ONE card (its id, short link, `<number>-<name>` or its name) and a file name that card has;
 *   4. the file name AND its size equal to the attachment's `bytes`, all such attachments on one card;
 *   5. a name every remaining attachment with it shares with one card, and no more files of that name than they.
 * A file that could belong to two cards is skipped as ambiguous, never guessed. Files over `maxFileBytes`, of a type
 * that cannot be attached, or matching nothing are skipped with the reason. The totals cap (`FILE_IMPORT_LIMITS`) is
 * the caller's: `zipContents` already refused a ZIP past it.
 */
export function matchFiles(files: readonly ZipFile[], refs: readonly FileRef[], maxFileBytes: number): MatchResult {
  const byPath = new Map<string, number>();
  const byName = new Map<string, number[]>();
  const byAtt = new Map<string, number>();
  const byFolder = new Map<string, {cards: Set<string>; strength: number}>();
  const byCard = new Map<string, number[]>();
  const bySize = new Map<string, number[]>();
  const unsized = new Map<string, number[]>();
  const refNames: Set<string>[] = [];
  const push = <K,>(m: Map<K, number[]>, k: K, i: number) => (m.get(k) ?? m.set(k, []).get(k)!).push(i);
  refs.forEach((r, i) => {
    if (r.path) byPath.set(r.path, i);
    const names = new Set((r.names ?? []).map(nameKey).filter(Boolean));
    refNames.push(names);
    push(byCard, r.ext, i);
    for (const k of names) {
      push(byName, k, i);
      if (typeof r.bytes === 'number') push(bySize, `${k}\n${r.bytes}`, i);
      else push(unsized, k, i);
    }
    if (r.attId) byAtt.set(r.attId.toLowerCase(), i);
    if (r.attId || r.card) {
      for (const [k, strength] of folderKeys(r)) {
        const f = byFolder.get(k) ?? byFolder.set(k, {cards: new Set(), strength}).get(k)!;
        f.cards.add(r.ext);
        f.strength = Math.min(f.strength, strength);
      }
    }
  });

  const claimed = new Uint8Array(refs.length);
  const owner: (number | undefined)[] = new Array(files.length);
  const how: MatchHow[] = new Array(files.length);
  const ambiguousAt = new Uint8Array(files.length);
  const claim = (f: number, r: number, h: MatchHow) => {
    owner[f] = r;
    how[f] = h;
    claimed[r] = 1;
  };
  const open = (r: number) => !claimed[r];
  const keyOf = files.map(f => nameKey(f.name));

  // 1. Exact path.
  files.forEach((file, f) => {
    const r = byPath.get(file.path);
    if (r !== undefined && open(r)) claim(f, r, 'path');
  });

  // 2. The attachment id in the path. Two files naming one id: the one with the attachment's name, else neither.
  if (byAtt.size) {
    const wanting = new Map<number, number[]>();
    files.forEach((file, f) => {
      if (owner[f] !== undefined) return;
      const ids = new Set<number>();
      for (const m of file.path.matchAll(HEX24)) {
        const r = byAtt.get(m[0].toLowerCase());
        if (r !== undefined) ids.add(r);
      }
      if (ids.size !== 1) return;
      const r = [...ids][0]!;
      if (open(r)) (wanting.get(r) ?? wanting.set(r, []).get(r)!).push(f);
    });
    for (const [r, fs] of wanting) {
      const pick = fs.length === 1 ? fs : fs.filter(f => refNames[r]!.has(keyOf[f]!));
      if (pick.length === 1) claim(pick[0]!, r, 'id');
    }
  }

  // 3. A folder naming one card, and a file name that card has.
  if (byFolder.size) {
    files.forEach((file, f) => {
      if (owner[f] !== undefined) return;
      const segments = file.path.split('/').slice(0, -1);
      let best = -1;
      let cards = new Set<string>();
      for (const seg of segments) {
        const hit = byFolder.get(slugKey(seg));
        if (!hit) continue;
        if (hit.strength > best) {
          best = hit.strength;
          cards = new Set(hit.cards);
        } else if (hit.strength === best) for (const c of hit.cards) cards.add(c);
      }
      if (cards.size !== 1) return;
      const card = [...cards][0]!;
      const cands = (byCard.get(card) ?? []).filter(r => open(r) && refNames[r]!.has(keyOf[f]!));
      if (!cands.length) return;
      const sized = cands.filter(r => refs[r]!.bytes === file.size);
      claim(f, (sized[0] ?? cands[0])!, 'folder');
    });
  }

  /** The open attachments a file may be, or null when they span more than one card. */
  const oneCard = (cands: number[]): boolean => cands.length > 0 && cands.every(r => refs[r]!.ext === refs[cands[0]!]!.ext);

  // 4. Name and size. Only when no open attachment of that name on ANOTHER card has an unknown size.
  const rest = () => files.map((_, f) => f).filter(f => owner[f] === undefined);
  {
    const groups = new Map<string, number[]>();
    for (const f of rest()) {
      const k = `${keyOf[f]}\n${files[f]!.size}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(f);
    }
    for (const [k, fs] of groups) {
      const sized = (bySize.get(k) ?? []).filter(open);
      if (!oneCard(sized) || fs.length > sized.length) continue;
      const card = refs[sized[0]!]!.ext;
      if ((unsized.get(keyOf[fs[0]!]!) ?? []).some(r => open(r) && refs[r]!.ext !== card)) continue;
      fs.forEach((f, i) => claim(f, sized[i]!, 'size'));
    }
  }

  // 5. A unique name among what is left.
  {
    const groups = new Map<string, number[]>();
    for (const f of rest()) (groups.get(keyOf[f]!) ?? groups.set(keyOf[f]!, []).get(keyOf[f]!)!).push(f);
    for (const fs of groups.values()) {
      const named = (byName.get(keyOf[fs[0]!]!) ?? []).filter(open);
      if (!named.length) continue;
      if (!oneCard(named) || fs.length > named.length) {
        for (const f of fs) ambiguousAt[f] = 1;
        continue;
      }
      fs.forEach((f, i) => claim(f, named[i]!, 'name'));
    }
  }

  const matched: FileMatch[] = [];
  const skipped: Skipped[] = [];
  const by: Record<MatchHow, number> = {path: 0, id: 0, folder: 0, size: 0, name: 0};
  const ambiguous = new Map<string, {name: string; files: number}>();
  let bytes = 0;
  files.forEach((file, f) => {
    const r = owner[f];
    if (r === undefined) {
      if (ambiguousAt[f]) {
        skipped.push({path: file.path, reason: 'ambiguous'});
        const a = ambiguous.get(keyOf[f]!) ?? ambiguous.set(keyOf[f]!, {name: file.name, files: 0}).get(keyOf[f]!)!;
        a.files++;
      } else skipped.push({path: file.path, reason: 'unmatched'});
      return;
    }
    const ref = refs[r]!;
    const type = fileType(file.name, ref.type);
    if (!type) {
      skipped.push({path: file.path, reason: 'type'});
      return;
    }
    if (file.size > maxFileBytes) {
      skipped.push({path: file.path, reason: 'too_large'});
      return;
    }
    matched.push({file, ext: ref.ext, key: fileKey(ref.ext, file.path), type, ...(ref.url ? {url: ref.url} : {}), how: how[f]!});
    by[how[f]!]++;
    bytes += file.size;
  });
  return {matched, skipped, bytes, by, ambiguous: [...ambiguous.values()]};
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
 * Item 22: the board JSON inside a Trello Premium export ZIP. The one `*.json` in it; when a card also has a `.json`
 * attachment, the one at the top of the ZIP. Over `maxBytes` (the Trello JSON cap) it is refused, never read.
 */
export function boardJsonEntry(files: readonly ZipFile[], maxBytes: number): {entry: ZipFile} | {error: 'none' | 'many' | 'too_big'} {
  const jsons = files.filter(f => f.name.toLowerCase().endsWith('.json'));
  if (!jsons.length) return {error: 'none'};
  const top = jsons.filter(f => !f.path.includes('/'));
  const entry = jsons.length === 1 ? jsons[0]! : top.length === 1 ? top[0]! : null;
  if (!entry) return {error: 'many'};
  if (entry.size > maxBytes) return {error: 'too_big'};
  return {entry};
}

/** A file Trello itself keeps: `isUpload`, or an address under trello.com's `/attachments/`. Links stay links. */
export function isTrelloUpload(a: Obj): boolean {
  if (a.isUpload === true) return true;
  try {
    const u = new URL(str(a.url));
    return u.protocol === 'https:' && (u.hostname === 'trello.com' || u.hostname.endsWith('.trello.com')) && u.pathname.includes('/attachments/');
  } catch {
    return false;
  }
}

/**
 * Trello: the files Trello hosted, per card of the plan (`cardExts`), with what may name them in a ZIP: the
 * attachment's name, its `fileName` and the last part of its URL; its id and size; the card's short link, number and name.
 */
export function trelloFileRefs(json: unknown, cardExts: ReadonlySet<string>): FileRef[] {
  if (!isObj(json) || !Array.isArray(json.cards)) return [];
  const out: FileRef[] = [];
  for (const card of json.cards) {
    if (!isObj(card) || !cardExts.has(str(card.id)) || !Array.isArray(card.attachments)) continue;
    const info: NonNullable<FileRef['card']> = {};
    if (/^[A-Za-z0-9]{1,24}$/.test(str(card.shortLink))) info.shortLink = str(card.shortLink);
    if (Number.isSafeInteger(card.idShort)) info.idShort = card.idShort as number;
    if (str(card.name).trim()) info.name = str(card.name).trim().slice(0, 200);
    for (const a of card.attachments) {
      if (!isObj(a) || !isTrelloUpload(a)) continue;
      const url = normalUrl(str(a.url));
      const names = [str(a.name), str(a.fileName), url ? urlFileName(url) : ''].map(s => s.trim()).filter(Boolean);
      if (!names.length) continue;
      const attId = /^[0-9a-f]{24}$/i.test(str(a.id)) ? str(a.id) : '';
      const bytes = typeof a.bytes === 'number' && Number.isSafeInteger(a.bytes) && a.bytes >= 0 ? a.bytes : undefined;
      out.push({ext: str(card.id), names: [...new Set(names)], ...(url ? {url} : {}), ...(attId ? {attId} : {}), ...(bytes !== undefined ? {bytes} : {}), card: info});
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
