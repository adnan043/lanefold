import {strToU8, zipSync} from 'fflate';
import {describe, expect, it} from 'vitest';

import {readZipIndex, ZipWriter, type Sink} from '../src/app/settings/zip-browser';
import {matchFiles, type FileRef} from '../src/lib/import-files';
import {cardFilePaths} from '../src/lib/zip-paths';
import {readDirectory, readEnd} from '../src/lib/zip-read';

/**
 * Item 20 at size: the browser's ZIP writer streams 2,000 files (2 GB) with memory that stays flat, and reading and
 * matching a ZIP of 5,000 files stays quick. Numbers are printed for the report.
 */
const MB = 1024 * 1024;
const mb = (n: number) => Math.round(n / MB);

/**
 * A file as a download hands it over: a stream of 64 KB chunks. (Not a Node `Blob`: Node keeps the memory of a read
 * Blob stream for a long while, up to 1.7 GB for these 2,000 even after a collection, which a browser doesn't.)
 */
const download = (bytes: Uint8Array): Blob =>
  ({
    stream: () => {
      let at = 0;
      return new ReadableStream<Uint8Array>({
        pull(c) {
          if (at >= bytes.length) return c.close();
          c.enqueue(bytes.slice(at, (at += 64 * 1024)));
        },
      });
    },
  }) as unknown as Blob;

describe('import and export files at size', () => {
  it('streams 2,000 files of 1 MB (2 GB) into a sink with bounded memory, and the result is a readable ZIP', {timeout: 240_000}, async () => {
    const FILES = 2000;
    const piece = new Uint8Array(MB).map((_, i) => i & 255);
    let written = 0;
    let tail = new Uint8Array(0);
    const sink: Sink = {
      // Keeps only the last 1 MB, like a file on disk would keep the rest.
      write: async chunk => {
        written += chunk.length;
        const all = new Uint8Array(tail.length + chunk.length);
        all.set(tail);
        all.set(chunk, tail.length);
        const next = all.length > MB ? all.slice(all.length - MB) : all;
        tail = next;
      },
      close: async () => undefined,
      abort: async () => undefined,
    };
    global.gc?.();
    const base = process.memoryUsage();
    let peakRss = base.rss;
    let peakHeap = base.heapUsed;
    const started = performance.now();
    const writer = new ZipWriter(sink);
    await writer.add('workspace.json', '{"format":"lanefold.workspace","version":1}');
    for (let i = 0; i < FILES; i++) {
      const [path] = cardFilePaths('Big board', {id: i + 1, number: i + 1, title: `Card ${i + 1}`}, ['scan.pdf']);
      await writer.add(path!, download(piece));
      if (i % 50 === 0) {
        global.gc?.(); // measure what is held, not garbage waiting for a collection
        const m = process.memoryUsage();
        peakRss = Math.max(peakRss, m.rss);
        peakHeap = Math.max(peakHeap, m.heapUsed);
      }
    }
    await writer.end();
    const seconds = (performance.now() - started) / 1000;
    expect(written).toBeGreaterThan(FILES * MB);
    // The directory at the end lists every file, at the right offsets.
    const end = readEnd(tail, written - tail.length);
    if (!end || 'zip64At' in end) throw new Error('no end record');
    expect(end.count).toBe(FILES + 1);
    const cdStart = end.cdOffset - (written - tail.length);
    const entries = readDirectory(tail.subarray(cdStart, cdStart + end.cdSize), end.count)!;
    expect(entries.length).toBe(FILES + 1);
    expect(entries[FILES]!.name).toBe('files/Big board/2000-Card 2000/scan.pdf');
    console.log(`[large] ZIP stream: ${FILES} files, ${mb(written)} MB in ${seconds.toFixed(1)} s; RSS +${mb(peakRss - base.rss)} MB, heap +${mb(peakHeap - base.heapUsed)} MB over start`);
    // Flat memory: far below the 2 GB written (the whole ZIP never sits in memory).
    if (global.gc) expect(peakRss - base.rss).toBeLessThan(400 * MB);
    expect(peakHeap - base.heapUsed).toBeLessThan(200 * MB);
  });

  it('reads and matches a ZIP of 5,000 files next to 5,000 cards quickly', () => {
    const tree: Record<string, Uint8Array> = {};
    const refs: FileRef[] = [];
    for (let i = 1; i <= 5000; i++) {
      tree[`attachments/${i}/shot-${i}.png`] = strToU8(`png ${i}`);
      refs.push({ext: `card${i}`, names: [`shot-${i}.png`]});
    }
    const file = new File([zipSync(tree, {level: 0}) as Uint8Array<ArrayBuffer>], 'big.zip');
    const started = performance.now();
    return readZipIndex(file).then(read => {
      if (!read.ok) throw new Error(read.refused);
      const match = matchFiles(read.index.files, refs, 10 * MB);
      const ms = performance.now() - started;
      console.log(`[large] read + match 5,000 files: ${ms.toFixed(0)} ms (${mb(file.size)} MB ZIP)`);
      expect(match.matched.length).toBe(5000);
      expect(match.matched[4999]).toMatchObject({ext: 'card5000'});
      expect(ms).toBeLessThan(5000);
    });
  });
});
