/**
 * Reading a ZIP's table of contents, safely (roadmap item 20, docs/product/features/import-export-files.md). PURE: bytes
 * in, plain objects out; the browser (src/app/settings/zip-browser.ts) reads the bytes from slices of the picked file, so
 * a 5 GB ZIP is never loaded whole. The server never unzips anything.
 *
 * A ZIP is untrusted input. What is refused or left out, before one byte of a file is read:
 *   - more than `entries` entries, more than `files` files, or more than `totalBytes` declared (uncompressed);
 *   - an entry that looks like a bomb: over `ratioFloor` and compressed more than `ratio` to 1; two entries sharing data;
 *   - directories, hidden and OS files (`__MACOSX/`, `.DS_Store`, `Thumbs.db`, any segment starting with a dot): ignored;
 *   - `..`, absolute paths and drive letters, symlinks, encrypted entries, methods other than stored (0) and deflate (8):
 *     listed as skipped, never read.
 * While an entry is inflated, `ByteBudget` counts what comes out and stops past the declared size (a lying header).
 */

export const ZIP_LIMITS = {
  entries: 20_000,
  files: 5_000,
  totalBytes: 5 * 1024 ** 3,
  ratio: 200,
  ratioFloor: 1024 * 1024,
  /** End of central directory (22) + the longest comment (65,535). */
  tailBytes: 22 + 65_535,
  /** The central directory itself is read whole: 20,000 entries with long names fit. */
  directoryBytes: 16 * 1024 * 1024,
} as const;

export type ZipEnd = {count: number; cdOffset: number; cdSize: number};
export type RawEntry = {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  size: number;
  offset: number;
  madeBy: number;
  external: number;
};
export type ZipFile = {path: string; name: string; size: number; compressedSize: number; method: number; offset: number};
/** Why a file was left out: of a ZIP being imported, or of a "Download with files" (`gone`, `failed`, `expired`). */
export type SkipReason = 'unsafe_path' | 'symlink' | 'encrypted' | 'unsupported' | 'too_large' | 'type' | 'unmatched' | 'ambiguous' | 'damaged' | 'failed' | 'gone' | 'expired' | 'card_full';
export type Skipped = {path: string; reason: SkipReason};
export type ZipRefusal = 'not_zip' | 'too_many_entries' | 'too_many_files' | 'too_big' | 'bomb' | 'zip64_unreadable';

const u16 = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8);
const u32 = (b: Uint8Array, o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;
const u64 = (b: Uint8Array, o: number) => u32(b, o) + u32(b, o + 4) * 2 ** 32;

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/**
 * The end record, from the file's last `tailBytes` (`tail` starts at byte `tailStart` of the file). A ZIP64 archive
 * answers `{zip64At}`: read 56 bytes there and pass them to `readZip64End`.
 */
export function readEnd(tail: Uint8Array, tailStart: number): ZipEnd | {zip64At: number} | null {
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32(tail, i) !== EOCD) continue;
    const count = u16(tail, i + 10);
    const cdSize = u32(tail, i + 12);
    const cdOffset = u32(tail, i + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const at = i - 20;
      if (at < 0 || u32(tail, at) !== ZIP64_LOCATOR) return null;
      return {zip64At: u64(tail, at + 8)};
    }
    if (cdOffset + cdSize > tailStart + i) return null;
    return {count, cdOffset, cdSize};
  }
  return null;
}

export function readZip64End(record: Uint8Array): ZipEnd | null {
  if (record.length < 56 || u32(record, 0) !== ZIP64_EOCD) return null;
  return {count: u64(record, 32), cdSize: u64(record, 40), cdOffset: u64(record, 48)};
}

const utf8 = new TextDecoder('utf-8');

/** Every entry of the central directory, or null when it is damaged. Stops at `ZIP_LIMITS.entries + 1`. */
export function readDirectory(cd: Uint8Array, count: number): RawEntry[] | null {
  const out: RawEntry[] = [];
  let p = 0;
  for (let n = 0; n < count && n <= ZIP_LIMITS.entries; n++) {
    if (p + 46 > cd.length || u32(cd, p) !== CENTRAL) return null;
    const madeBy = u16(cd, p + 4);
    const flags = u16(cd, p + 8);
    const method = u16(cd, p + 10);
    let compressedSize = u32(cd, p + 20);
    let size = u32(cd, p + 24);
    const nameLen = u16(cd, p + 28);
    const extraLen = u16(cd, p + 30);
    const commentLen = u16(cd, p + 32);
    const external = u32(cd, p + 38);
    let offset = u32(cd, p + 42);
    const end = p + 46 + nameLen + extraLen + commentLen;
    if (end > cd.length) return null;
    const name = utf8.decode(cd.subarray(p + 46, p + 46 + nameLen));
    // ZIP64 extra field (0x0001): the values that are 0xFFFFFFFF above, in this order.
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = u16(cd, e);
      const len = u16(cd, e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff && q + 8 <= e + 4 + len) (size = u64(cd, q)), (q += 8);
        if (compressedSize === 0xffffffff && q + 8 <= e + 4 + len) (compressedSize = u64(cd, q)), (q += 8);
        if (offset === 0xffffffff && q + 8 <= e + 4 + len) offset = u64(cd, q);
      }
      e += 4 + len;
    }
    out.push({name, method, flags, compressedSize, size, offset, madeBy, external});
    p = end;
  }
  return out;
}

/** Where an entry's data starts, from its local header (30 bytes + name + extra, read at `entry.offset`). */
export function dataStart(localHeader: Uint8Array, offset: number): number | null {
  if (localHeader.length < 30 || u32(localHeader, 0) !== LOCAL) return null;
  return offset + 30 + u16(localHeader, 26) + u16(localHeader, 28);
}

const OS_FILES = new Set(['__macosx', 'thumbs.db', 'desktop.ini']);

/**
 * The entry's path, normalised (`a/b/c.png`), or why it is left out: `ignore` (a directory, a hidden or OS file) or
 * `unsafe` (`..`, an absolute path, a drive letter, an empty name).
 */
export function entryPath(raw: string): {path: string} | {ignore: true} | {unsafe: true} {
  const name = raw.replace(/\\/g, '/');
  if (name.endsWith('/')) return {ignore: true};
  if (!name || name.startsWith('/') || /^[a-zA-Z]:/.test(name) || /[\u0000]/.test(name)) return {unsafe: true};
  const parts = name.split('/').filter(s => s !== '' && s !== '.');
  if (!parts.length || parts.some(s => s === '..')) return {unsafe: true};
  if (parts.some(s => s.startsWith('.') || OS_FILES.has(s.toLowerCase()))) return {ignore: true};
  return {path: parts.join('/')};
}

const isSymlink = (e: RawEntry) => e.madeBy >> 8 === 3 && ((e.external >>> 16) & 0xf000) === 0xa000;

export type Contents = {ok: true; files: ZipFile[]; skipped: Skipped[]; totalBytes: number} | {ok: false; refused: ZipRefusal};

/**
 * The files of a ZIP that may be read, with what was left out and why. `maxFileBytes`: larger files are skipped
 * (`too_large`), not refused. Anything that looks like a bomb refuses the whole ZIP.
 */
export function zipContents(entries: readonly RawEntry[], end: ZipEnd, maxFileBytes = Number.MAX_SAFE_INTEGER): Contents {
  if (entries.length > ZIP_LIMITS.entries || end.count > ZIP_LIMITS.entries) return {ok: false, refused: 'too_many_entries'};
  const files: ZipFile[] = [];
  const skipped: Skipped[] = [];
  const offsets = new Set<number>();
  let total = 0;
  for (const e of entries) {
    const where = entryPath(e.name);
    if ('ignore' in where) continue;
    if ('unsafe' in where) {
      skipped.push({path: e.name.slice(0, 300), reason: 'unsafe_path'});
      continue;
    }
    const {path} = where;
    if (isSymlink(e)) {
      skipped.push({path, reason: 'symlink'});
      continue;
    }
    if (e.flags & 1) {
      skipped.push({path, reason: 'encrypted'});
      continue;
    }
    if (e.method !== 0 && e.method !== 8) {
      skipped.push({path, reason: 'unsupported'});
      continue;
    }
    // A stored entry is exactly as large as its data; a bomb shares data between entries or claims an absurd ratio.
    if (e.method === 0 && e.size !== e.compressedSize) return {ok: false, refused: 'bomb'};
    if (e.size > ZIP_LIMITS.ratioFloor && e.size > e.compressedSize * ZIP_LIMITS.ratio) return {ok: false, refused: 'bomb'};
    if (offsets.has(e.offset) || e.offset + e.compressedSize > end.cdOffset) return {ok: false, refused: 'bomb'};
    offsets.add(e.offset);
    total += e.size;
    if (total > ZIP_LIMITS.totalBytes) return {ok: false, refused: 'too_big'};
    if (e.size === 0) continue;
    if (e.size > maxFileBytes) {
      skipped.push({path, reason: 'too_large'});
      continue;
    }
    files.push({path, name: path.slice(path.lastIndexOf('/') + 1), size: e.size, compressedSize: e.compressedSize, method: e.method, offset: e.offset});
    if (files.length > ZIP_LIMITS.files) return {ok: false, refused: 'too_many_files'};
  }
  return {ok: true, files, skipped, totalBytes: total};
}

/** Counts the bytes an entry inflates to; throws `ZipBomb` past `limit` (its declared size, or the plan's file size). */
export class ZipBomb extends Error {}
export class ByteBudget {
  private used = 0;
  constructor(private readonly limit: number) {}
  add(n: number): void {
    this.used += n;
    if (this.used > this.limit) throw new ZipBomb('This file inflates past its declared size.');
  }
  get total(): number {
    return this.used;
  }
}
