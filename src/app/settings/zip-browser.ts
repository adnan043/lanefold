import {Inflate, Zip, ZipPassThrough} from 'fflate';

import {ByteBudget, dataStart, readDirectory, readEnd, readZip64End, ZIP_LIMITS, ZipBomb, zipContents, type Skipped, type ZipEnd, type ZipFile, type ZipRefusal} from '../../lib/zip-read';

/**
 * The browser's ZIP reading and writing (roadmap item 20, docs/product/features/import-export-files.md), the ONLY place
 * that imports `fflate`. The server never zips or unzips.
 *
 * Reading: the table of contents comes from slices of the picked file (`src/lib/zip-read.ts` decides what may be read);
 * one entry at a time is sliced (stored) or inflated (deflate) while `ByteBudget` counts the bytes, so a lying header
 * or a bomb stops at its declared size. Writing: STORED entries (`ZipPassThrough`), streamed to a sink one file at a
 * time, waiting for the sink (a file on disk, or memory) before the next chunk.
 */

export type ZipIndex = {file: File; end: ZipEnd; files: ZipFile[]; skipped: Skipped[]; totalBytes: number};

const bytesOf = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer());

/** The ZIP's readable files, or why it is refused. `maxFileBytes`: larger files are listed as skipped. */
export async function readZipIndex(file: File, maxFileBytes?: number): Promise<{ok: true; index: ZipIndex} | {ok: false; refused: ZipRefusal}> {
  if (file.size < 22) return {ok: false, refused: 'not_zip'};
  const tailStart = Math.max(0, file.size - ZIP_LIMITS.tailBytes);
  const found = readEnd(await bytesOf(file.slice(tailStart)), tailStart);
  if (!found) return {ok: false, refused: 'not_zip'};
  let end: ZipEnd | null;
  if ('zip64At' in found) {
    end = found.zip64At + 56 <= file.size ? readZip64End(await bytesOf(file.slice(found.zip64At, found.zip64At + 56))) : null;
    if (!end) return {ok: false, refused: 'zip64_unreadable'};
  } else end = found;
  if (end.count > ZIP_LIMITS.entries) return {ok: false, refused: 'too_many_entries'};
  if (end.cdSize > ZIP_LIMITS.directoryBytes || end.cdOffset + end.cdSize > file.size) return {ok: false, refused: end.cdSize > ZIP_LIMITS.directoryBytes ? 'too_many_entries' : 'not_zip'};
  const entries = readDirectory(await bytesOf(file.slice(end.cdOffset, end.cdOffset + end.cdSize)), end.count);
  if (!entries) return {ok: false, refused: 'not_zip'};
  const contents = zipContents(entries, end, maxFileBytes);
  if (!contents.ok) return contents;
  return {ok: true, index: {file, end, files: contents.files, skipped: contents.skipped, totalBytes: contents.totalBytes}};
}

export class ZipDamaged extends Error {}

/**
 * One entry's bytes as a Blob of type `type`. Stored: a slice of the picked file (nothing read into memory). Deflate:
 * inflated chunk by chunk, counted, and refused past `entry.size` or `limit`; a short result is damaged.
 */
export async function readEntry(file: File, entry: ZipFile, type: string, signal?: AbortSignal, limit = entry.size): Promise<Blob> {
  const head = await bytesOf(file.slice(entry.offset, entry.offset + 30));
  const nameExtra = head.length === 30 ? (head[26]! | (head[27]! << 8)) + (head[28]! | (head[29]! << 8)) : 0;
  const start = dataStart(head, entry.offset);
  if (start === null || start - entry.offset !== 30 + nameExtra || start + entry.compressedSize > file.size) throw new ZipDamaged('damaged');
  const data = file.slice(start, start + entry.compressedSize);
  if (entry.method === 0) {
    if (data.size !== entry.size) throw new ZipDamaged('damaged');
    return data.slice(0, data.size, type);
  }
  const budget = new ByteBudget(Math.min(entry.size, limit));
  const out: Uint8Array[] = [];
  let failure: unknown = null;
  const inflate = new Inflate((chunk: Uint8Array) => {
    try {
      budget.add(chunk.length);
      out.push(chunk);
    } catch (error) {
      failure = error;
    }
  });
  const reader = data.stream().getReader();
  try {
    for (;;) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const {done, value} = await reader.read();
      if (done) break;
      inflate.push(value, false);
      if (failure) throw failure;
    }
    inflate.push(new Uint8Array(0), true);
  } catch (error) {
    if (error instanceof ZipBomb || (error instanceof DOMException && error.name === 'AbortError')) throw error;
    throw new ZipDamaged('damaged');
  } finally {
    reader.releaseLock();
  }
  if (failure) throw failure;
  if (budget.total !== entry.size) throw new ZipDamaged('damaged');
  return new Blob(out as BlobPart[], {type});
}

/** Where a ZIP's bytes go: a file on disk (`FileSystemWritableFileStream`) or memory. Each write is awaited. */
export type Sink = {write: (chunk: Uint8Array) => Promise<void>; close: () => Promise<void>; abort: () => Promise<void>};

export function memorySink(): Sink & {blob: () => Blob} {
  let parts: Uint8Array[] = [];
  return {
    write: async chunk => void parts.push(chunk),
    close: async () => undefined,
    abort: async () => void (parts = []),
    blob: () => new Blob(parts as BlobPart[], {type: 'application/zip'}),
  };
}

/** The browser offers a save dialog (Chromium): the ZIP is streamed straight to disk. */
export const canStreamToDisk = (): boolean => typeof window !== 'undefined' && 'showSaveFilePicker' in window;

type SaveHandle = {createWritable: () => Promise<{write: (b: BufferSource) => Promise<void>; close: () => Promise<void>; abort: () => Promise<void>}>};

/** Asks where to save `name` (MUST run right after a click). Null when the person closed the dialog. */
export async function diskSink(name: string): Promise<Sink | null> {
  const pick = (window as unknown as {showSaveFilePicker: (o: unknown) => Promise<SaveHandle>}).showSaveFilePicker;
  let handle: SaveHandle;
  try {
    handle = await pick({suggestedName: name, types: [{description: 'ZIP', accept: {'application/zip': ['.zip']}}]});
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
  const out = await handle.createWritable();
  return {write: chunk => out.write(chunk as BufferSource), close: () => out.close(), abort: () => out.abort()};
}

/** Saves a Blob through the browser's downloads (memory parts on browsers without a save dialog). */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * A ZIP written entry by entry, STORED, into a sink. `add` takes the bytes as a Blob (read in chunks) or a string;
 * entries are written one after another (callers may call `add` from parallel downloads: they queue).
 */
export class ZipWriter {
  private zip: Zip;
  private pending: Promise<void> = Promise.resolve();
  private failure: unknown = null;
  private queue: Promise<void> = Promise.resolve();
  written = 0;

  constructor(private sink: Sink) {
    this.zip = new Zip((err, chunk, final) => {
      if (err) {
        this.failure = err;
        return;
      }
      this.written += chunk.length;
      this.pending = this.pending.then(() => sink.write(chunk)).catch(error => void (this.failure ??= error));
      if (final) this.pending = this.pending.then(() => sink.close());
    });
  }

  private async drain() {
    await this.pending;
    if (this.failure) throw this.failure;
  }

  /** Adds one entry; resolves when its bytes reached the sink. */
  add(path: string, data: Blob | string, signal?: AbortSignal): Promise<void> {
    const run = async () => {
      const entry = new ZipPassThrough(path);
      this.zip.add(entry);
      if (typeof data === 'string') {
        entry.push(new TextEncoder().encode(data), true);
        return this.drain();
      }
      const reader = data.stream().getReader();
      try {
        for (;;) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          const {done, value} = await reader.read();
          if (done) break;
          entry.push(value, false);
          await this.drain();
        }
      } finally {
        reader.releaseLock();
      }
      entry.push(new Uint8Array(0), true);
      await this.drain();
    };
    const next = this.queue.then(run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Writes the central directory and closes the sink. */
  async end(): Promise<void> {
    await this.queue;
    this.zip.end();
    await this.drain();
  }

  async abort(): Promise<void> {
    this.zip.terminate();
    await this.sink.abort().catch(() => undefined);
  }
}
