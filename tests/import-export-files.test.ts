import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';

import {strToU8, zipSync, type Zippable} from 'fflate';
import {describe, expect, it} from 'vitest';

import {checkGenCard, planFromJira} from '../src/lib/card-import';
import {boardCsv, exportLayout, splitParts, skippedText, zipName} from '../src/lib/export-zip';
import {dropReplacedLinks, fileKey, fileType, jiraAttachmentName, jiraFileRefs, matchFiles, trelloFileRefs, urlFileName} from '../src/lib/import-files';
import {planFromLanefold, readWorkspace} from '../src/lib/lanefold-import';
import {BoardFolders, cardFilePaths, cardFolder, safeFileName, safeSegment, uniqueName} from '../src/lib/zip-paths';
import {ByteBudget, dataStart, entryPath, readDirectory, readEnd, readZip64End, ZIP_LIMITS, ZipBomb, zipContents, type RawEntry, type ZipEnd, type ZipFile} from '../src/lib/zip-read';

/* ------------------------------------------------------------- helpers */

/** Reads a whole in-memory ZIP the way the browser reads slices of a file. */
function contents(zip: Uint8Array, maxFileBytes?: number) {
  const tailStart = Math.max(0, zip.length - ZIP_LIMITS.tailBytes);
  const end = readEnd(zip.subarray(tailStart), tailStart);
  if (!end || 'zip64At' in end) throw new Error('no end record');
  const entries = readDirectory(zip.subarray(end.cdOffset, end.cdOffset + end.cdSize), end.count);
  if (!entries) throw new Error('damaged directory');
  return {end, entries, result: zipContents(entries, end, maxFileBytes)};
}

const end = (over: Partial<ZipEnd> = {}): ZipEnd => ({count: 1, cdOffset: 10_000_000, cdSize: 100, ...over});
const raw = (over: Partial<RawEntry> = {}): RawEntry => ({name: 'a.png', method: 0, flags: 0, compressedSize: 10, size: 10, offset: 0, madeBy: 20, external: 0, ...over});
const zf = (path: string, size = 10): ZipFile => ({path, name: path.slice(path.lastIndexOf('/') + 1), size, compressedSize: size, method: 0, offset: 0});

/* ------------------------------------------------------------- paths */

describe('zip paths: every segment is safe', () => {
  it('drops separators, reserved characters, control characters and @', () => {
    expect(safeSegment('a/b\\c:d*e?f"g<h>i|j@k')).toBe('a_b_c_d_e_f_g_h_i_j_k');
    expect(safeSegment('tab\there\u0000')).toBe('tab here');
  });
  it('never starts with a dot or ends with a dot or space, and never is a device name', () => {
    expect(safeSegment('...hidden')).toBe('hidden');
    expect(safeSegment('name. . ')).toBe('name');
    expect(safeSegment('CON')).toBe('_CON');
    expect(safeSegment('nul.txt')).toBe('_nul.txt');
    expect(safeSegment('')).toBe('untitled');
    expect(safeSegment('..')).toBe('untitled');
  });
  it('caps the length and keeps the extension of a file name', () => {
    expect(safeSegment('x'.repeat(200))).toHaveLength(60);
    const long = safeFileName(`${'y'.repeat(300)}.jpeg`);
    expect(long.endsWith('.jpeg')).toBe(true);
    expect(Array.from(long)).toHaveLength(100);
    expect(safeFileName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(safeFileName('.env')).toBe('env');
  });
  it('makes repeated names unique, ignoring case', () => {
    const used = new Set<string>();
    expect(uniqueName('a.png', used)).toBe('a.png');
    expect(uniqueName('A.png', used)).toBe('A (2).png');
    expect(uniqueName('a.png', used)).toBe('a (3).png');
  });
  it('board folders: the same name twice becomes name (2), stable per id', () => {
    const f = new BoardFolders();
    expect(f.add(1, 'Roadmap')).toBe('Roadmap');
    expect(f.add(2, 'roadmap')).toBe('roadmap (2)');
    expect(f.add(1, 'Roadmap')).toBe('Roadmap');
  });
  it('card folders and file paths', () => {
    expect(cardFolder({id: 9, number: 12, title: 'Fix: login / signup'})).toBe('12-Fix_ login _ signup');
    expect(cardFolder({id: 9, number: null, title: ''})).toBe('c9-');
    expect(cardFilePaths('Board', {id: 1, number: 3, title: 'T'}, ['a.png', 'a.png', 'b@x.pdf'])).toEqual([
      'files/Board/3-T/a.png',
      'files/Board/3-T/a (2).png',
      'files/Board/3-T/b_x.pdf',
    ]);
  });
});

/* ------------------------------------------------------------- zip reading */

describe('zip reading: entries, filters and bomb limits', () => {
  it('reads a real ZIP (stored and deflated) and finds where each entry starts', () => {
    const files: Zippable = {
      'pics/a.png': [strToU8('PNGDATA'), {level: 0}],
      'docs/b.txt': [strToU8('hello '.repeat(50)), {level: 6}],
    };
    const zip = zipSync(files);
    const {entries, result} = contents(zip);
    expect(entries.map(e => e.name)).toEqual(['pics/a.png', 'docs/b.txt']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.files.map(f => [f.path, f.name, f.method])).toEqual([
      ['pics/a.png', 'a.png', 0],
      ['docs/b.txt', 'b.txt', 8],
    ]);
    const first = result.files[0]!;
    const start = dataStart(zip.subarray(first.offset, first.offset + 30 + 300), first.offset)!;
    expect(new TextDecoder().decode(zip.subarray(start, start + first.compressedSize))).toBe('PNGDATA');
  });

  it('ignores directories, hidden and OS files; lists unsafe paths and symlinks as skipped', () => {
    const zip = zipSync({
      'ok.png': strToU8('1'),
      '__MACOSX/._ok.png': strToU8('2'),
      'folder/.DS_Store': strToU8('3'),
      'Thumbs.db': strToU8('4'),
      '../evil.png': strToU8('5'),
      'link.png': [strToU8('/etc/passwd'), {os: 3, attrs: (0o120777 << 16) >>> 0}],
      'empty/': new Uint8Array(),
    });
    const {result} = contents(zip);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.files.map(f => f.path)).toEqual(['ok.png']);
    expect(result.skipped).toEqual([
      {path: '../evil.png', reason: 'unsafe_path'},
      {path: 'link.png', reason: 'symlink'},
    ]);
  });

  it('entryPath refuses traversal, absolute and drive paths, and normalises backslashes', () => {
    expect(entryPath('a\\b\\c.png')).toEqual({path: 'a/b/c.png'});
    expect(entryPath('./a//b.png')).toEqual({path: 'a/b.png'});
    expect(entryPath('/etc/passwd')).toEqual({unsafe: true});
    expect(entryPath('C:/Windows/x.png')).toEqual({unsafe: true});
    expect(entryPath('a/../../b.png')).toEqual({unsafe: true});
    expect(entryPath('a/.git/config')).toEqual({ignore: true});
    expect(entryPath('dir/')).toEqual({ignore: true});
  });

  it('skips encrypted entries, other methods and files over the plan size', () => {
    const out = zipContents(
      [raw({name: 'enc.png', flags: 1}), raw({name: 'bz.png', method: 12, offset: 100}), raw({name: 'big.png', size: 50, compressedSize: 50, offset: 200}), raw({name: 'ok.png', offset: 300})],
      end({count: 4}),
      20
    );
    expect(out.ok && out.skipped).toEqual([
      {path: 'enc.png', reason: 'encrypted'},
      {path: 'bz.png', reason: 'unsupported'},
      {path: 'big.png', reason: 'too_large'},
    ]);
    expect(out.ok && out.files.map(f => f.path)).toEqual(['ok.png']);
  });

  it('refuses a ZIP that looks like a bomb or is too big', () => {
    // A ratio over 200:1 above 1 MB.
    expect(zipContents([raw({method: 8, size: 300 * 1024 * 1024, compressedSize: 1024 * 1024})], end())).toEqual({ok: false, refused: 'bomb'});
    // A stored entry whose sizes disagree.
    expect(zipContents([raw({size: 20, compressedSize: 10})], end())).toEqual({ok: false, refused: 'bomb'});
    // Two entries sharing one piece of data (the overlapping-file bomb).
    expect(zipContents([raw({name: 'a.png'}), raw({name: 'b.png'})], end({count: 2}))).toEqual({ok: false, refused: 'bomb'});
    // Data past the central directory.
    expect(zipContents([raw({offset: 9_999_995})], end())).toEqual({ok: false, refused: 'bomb'});
    // More than 5 GB declared.
    const big = Array.from({length: 3}, (_, i) => raw({name: `${i}.mp4`, size: 2 * 1024 ** 3, compressedSize: 2 * 1024 ** 3, offset: i * 2 * 1024 ** 3}));
    expect(zipContents(big, end({count: 3, cdOffset: 7 * 1024 ** 3}))).toEqual({ok: false, refused: 'too_big'});
    // Too many entries / files.
    expect(zipContents([], end({count: ZIP_LIMITS.entries + 1}))).toEqual({ok: false, refused: 'too_many_entries'});
    const many = Array.from({length: ZIP_LIMITS.files + 1}, (_, i) => raw({name: `${i}.png`, offset: i * 10, size: 1, compressedSize: 1}));
    expect(zipContents(many, end({count: many.length}))).toEqual({ok: false, refused: 'too_many_files'});
  });

  it('counts inflated bytes and stops past the limit', () => {
    const budget = new ByteBudget(10);
    budget.add(6);
    expect(() => budget.add(5)).toThrow(ZipBomb);
  });

  it('reads the ZIP64 end record', () => {
    const rec = new Uint8Array(56);
    const dv = new DataView(rec.buffer);
    dv.setUint32(0, 0x06064b50, true);
    dv.setUint32(32, 7, true);
    dv.setUint32(40, 900, true);
    dv.setUint32(48, 0, true);
    dv.setUint32(52, 1, true); // offset 2^32
    expect(readZip64End(rec)).toEqual({count: 7, cdSize: 900, cdOffset: 2 ** 32});
    expect(readEnd(new Uint8Array(100), 0)).toBeNull();
  });
});

/* ------------------------------------------------------------- matching */

describe('import files: types, keys and matching', () => {
  it('types come from the extension; SVG, HTML and script are never attachable', () => {
    expect(fileType('a.PNG')).toBe('image/png');
    expect(fileType('a.jpg', 'image/jpeg')).toBe('image/jpeg');
    expect(fileType('a.svg')).toBeNull();
    expect(fileType('a.html')).toBeNull();
    expect(fileType('a.js')).toBeNull();
    expect(fileType('noext')).toBeNull();
    // A declared type that disagrees with the extension does not win.
    expect(fileType('a.png', 'application/pdf')).toBe('image/png');
  });

  it('file keys are stable, short and differ per card and path', () => {
    const k = fileKey('c1', 'files/a.png');
    expect(k).toMatch(/^f[0-9a-f]{16}$/);
    expect(fileKey('c1', 'files/a.png')).toBe(k);
    expect(fileKey('c2', 'files/a.png')).not.toBe(k);
    expect(fileKey('c1', 'files/b.png')).not.toBe(k);
  });

  it('Lanefold: matched by exact path', () => {
    const out = matchFiles([zf('files/B/1-x/a.png'), zf('files/B/1-x/other.png')], [{ext: 'c1', path: 'files/B/1-x/a.png', type: 'image/png'}], 100);
    expect(out.matched.map(m => [m.ext, m.file.path, m.type])).toEqual([['c1', 'files/B/1-x/a.png', 'image/png']]);
    expect(out.skipped).toEqual([{path: 'files/B/1-x/other.png', reason: 'unmatched'}]);
    expect(out.bytes).toBe(10);
  });

  it('by name: case-insensitive, ambiguous names skipped, types and sizes checked', () => {
    const refs = [
      {ext: 'A', names: ['Shot.PNG']},
      {ext: 'B', names: ['dup.png']},
      {ext: 'C', names: ['dup.png']},
      {ext: 'D', names: ['page.html']},
      {ext: 'E', names: ['huge.pdf']},
    ];
    const out = matchFiles([zf('x/shot.png'), zf('dup.png'), zf('page.html'), zf('huge.pdf', 500), zf('nobody.png')], refs, 100);
    expect(out.matched.map(m => [m.ext, m.file.path])).toEqual([['A', 'x/shot.png']]);
    expect(out.skipped).toEqual([
      {path: 'dup.png', reason: 'ambiguous'},
      {path: 'page.html', reason: 'type'},
      {path: 'huge.pdf', reason: 'too_large'},
      {path: 'nobody.png', reason: 'unmatched'},
    ]);
  });

  it('a name twice on ONE card is not ambiguous', () => {
    const out = matchFiles([zf('a.png')], [{ext: 'A', names: ['a.png'], url: 'https://t/1'}, {ext: 'A', names: ['a.png'], url: 'https://t/2'}], 100);
    expect(out.matched).toHaveLength(1);
  });

  it('Trello: uploads only, names from name, fileName and the URL; a matched file replaces its link', () => {
    const json = {
      cards: [
        {
          id: 'card1',
          attachments: [
            {isUpload: true, name: 'Screen shot', fileName: 'shot.png', url: 'https://trello.com/1/cards/card1/attachments/a1/download/shot%20one.png'},
            {isUpload: false, name: 'docs', url: 'https://example.com/doc'},
          ],
        },
        {id: 'gone', attachments: [{isUpload: true, name: 'x.png', url: 'https://trello.com/x.png'}]},
      ],
    };
    const refs = trelloFileRefs(json, new Set(['card1']));
    expect(refs).toEqual([{ext: 'card1', names: ['Screen shot', 'shot.png', 'shot one.png'], url: 'https://trello.com/1/cards/card1/attachments/a1/download/shot%20one.png', card: {}}]);
    const out = matchFiles([zf('shot one.png')], refs, 100);
    const cards = dropReplacedLinks([{ext: 'card1', links: [{url: refs[0]!.url!}, {url: 'https://example.com/doc'}]}], out.matched);
    expect(cards[0]!.links).toEqual([{url: 'https://example.com/doc'}]);
    expect(urlFileName('not a url')).toBe('');
  });

  it('Jira: the file name of each Attachment cell, per card ext as planFromJira makes it', () => {
    expect(jiraAttachmentName('01/Jan/24 10:00 AM;557058:abc;my;file.png;https://x.atlassian.net/secure/attachment/1/my%3Bfile.png')).toBe('my;file.png');
    expect(jiraAttachmentName('https://x.atlassian.net/secure/attachment/1/a%20b.pdf')).toBe('a b.pdf');
    expect(jiraAttachmentName('plain.png')).toBe('plain.png');
    const rows = [
      ['Summary', 'Issue key', 'Status', 'Attachment', 'Attachment'],
      ['One', 'P-1', 'To Do', 'd;u;spec.pdf;https://j/1/spec.pdf', 'd;u;shot.png;https://j/2/shot.png'],
      ['Two', '', 'To Do', 'd;u;two.png;https://j/3/two.png', ''],
    ];
    const plan = planFromJira(rows, 'B');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const exts = new Set(plan.plan.cards.map(c => c.ext));
    expect(jiraFileRefs(rows, exts)).toEqual([
      {ext: 'P-1', names: ['spec.pdf']},
      {ext: 'P-1', names: ['shot.png']},
      {ext: 'r3', names: ['two.png']},
    ]);
  });
});

/* ------------------------------------------------------------- export layout */

const workspace = () => ({
  format: 'lanefold.workspace.v1',
  exportedAt: '2026-12-30T10:00:00.000Z',
  workspace: {name: 'Acme'},
  boards: [
    {id: 1, name: 'Roadmap', archived: false, lists: [{id: 10, name: 'Doing', archived: false}, {id: 11, name: 'Old', archived: true}], labels: [{id: 5, name: 'Bug', color: '#ff0000'}]},
    {id: 2, name: 'Roadmap', archived: false, lists: [{id: 20, name: 'To do', archived: false}], labels: []},
  ],
  cards: [
    {
      id: 100, board: 1, list: 10, number: 1, title: '=SUM(A1)', description: 'd', priority: 'high', startDate: null, dueDate: '2026-03-04', completed: false, archived: false,
      createdAt: '2026-01-01T00:00:00.000Z', parent: null, labels: ['Bug'], assignees: ['Ana', 'bob@example.com', 'Member'], votes: 0, links: [], mirrors: [], fields: [],
      checklists: [{title: 'c', items: [{text: 'i', done: true}, {text: 'j', done: false}]}],
      comments: [{author: 'Ana', createdAt: '2026-01-02T00:00:00.000Z', text: 'hello'}, {author: 'eve@example.com', createdAt: 'bad', text: 'x'}],
      attachments: [
        {id: 7, name: 'a.png', size: 300, type: 'image/png', zipPath: 'files/Roadmap/1-=SUM(A1)/a.png'},
        {name: 'site', size: 0, type: '', url: 'https://example.com'},
        {id: 8, name: 'evil', size: 1, type: 'text/plain', zipPath: 'files/../../evil'},
        {name: 'old.png', size: 5, type: 'image/png'},
      ],
    },
    {id: 101, board: 1, list: 10, number: 2, title: 'Child', description: '', priority: 'none', dueDate: null, completed: true, archived: false, createdAt: '2026-01-01T00:00:00.000Z', parent: 100, labels: [], assignees: [], checklists: [], comments: [], attachments: []},
    {id: 102, board: 1, list: 11, number: 3, title: 'In archived list', priority: 'none', archived: false, attachments: []},
    {id: 103, board: 1, list: 10, number: 4, title: 'Archived', priority: 'none', archived: true, attachments: []},
    {id: 200, board: 2, list: 20, number: 1, title: 'Other', priority: 'none', archived: false, attachments: [{id: 9, name: 'b.pdf', size: 50, type: 'application/pdf', zipPath: 'files/Roadmap (2)/1-Other/b.pdf'}]},
  ],
  truncated: false,
  counts: {boards: 2, cards: 5},
});

describe('export layout: the ZIP from the workspace JSON', () => {
  it('a CSV per board (folders unique), every file with its path, links and legacy files left out', () => {
    const layout = exportLayout(workspace())!;
    expect(layout.csvs.map(c => c.path)).toEqual(['boards/Roadmap.csv', 'boards/Roadmap (2).csv']);
    expect(layout.files).toEqual([
      {id: 7, path: 'files/Roadmap/1-=SUM(A1)/a.png', size: 300},
      {id: 9, path: 'files/Roadmap (2)/1-Other/b.pdf', size: 50},
    ]);
    expect(layout.bytes).toBe(350);
    expect(layout.legacy).toBe(2); // the traversal path and the file with no id
    expect(exportLayout({format: 'other'})).toBeNull();
  });

  it('the CSV has the board export columns, defuses formulas and never holds an email address', () => {
    const csv = exportLayout(workspace())!.csvs[0]!.text;
    expect(csv.startsWith('\ufeff"lane","card_id","title"')).toBe(true);
    expect(csv).toContain(`"'=SUM(A1)"`);
    expect(csv).toContain('"Ana; Member; Member"');
    expect(csv).toContain('"a.png; https://example.com; evil; old.png"');
    expect(csv).not.toMatch(/@/);
    expect(boardCsv([], new Map())).toBe('\ufeff"lane","card_id","title","description","labels","priority","assignees","start_date","due_date","completed","archived","checklist_done","checklist_total","comments","attachments","created_at","card_number"\r\n');
  });

  it('the job and the browser agree on every path (the same functions, the same order)', () => {
    const folders = new BoardFolders();
    folders.add(1, 'Roadmap');
    folders.add(2, 'Roadmap');
    expect(cardFilePaths(folders.get(2)!, {id: 200, number: 1, title: 'Other'}, ['b.pdf'])).toEqual(['files/Roadmap (2)/1-Other/b.pdf']);
  });

  it('parts: at most the part size, part 1 holds the JSON and CSVs, a huge file gets its own part', () => {
    const f = (id: number, size: number) => ({id, path: `files/${id}`, size});
    expect(splitParts([f(1, 4), f(2, 4), f(3, 4)], 2, 10).map(p => p.map(x => x.id))).toEqual([[1, 2], [3]]);
    expect(splitParts([f(1, 50), f(2, 1)], 2, 10).map(p => p.map(x => x.id))).toEqual([[], [1], [2]]);
    expect(splitParts([], 2, 10)).toEqual([[]]);
    expect(zipName('lanefold-acme', 1, 1)).toBe('lanefold-acme.zip');
    expect(zipName('lanefold-acme', 2, 3)).toBe('lanefold-acme-part-2.zip');
    expect(skippedText([{path: 'files/a.png', reason: 'gone'}])).toContain('files/a.png\tgone');
  });
});

/* ------------------------------------------------------------- lanefold import */

describe('Lanefold import: one board of the ZIP back into a plan', () => {
  it('lists the boards with their cards and files', () => {
    const ws = readWorkspace(workspace())!;
    expect(ws.name).toBe('Acme');
    expect(ws.boards.map(b => [b.id, b.name, b.cards, b.files, b.fileBytes])).toEqual([
      [1, 'Roadmap', 4, 2, 301],
      [2, 'Roadmap', 1, 1, 50],
    ]);
    expect(readWorkspace({format: 'x', boards: [], cards: []})).toBeNull();
  });

  it('plans open lists and cards, labels with colours, sub-cards, comments and files; no email leaves', () => {
    const ws = readWorkspace(workspace())!;
    const out = planFromLanefold(ws, 1, 'Roadmap copy');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.plan.board.name).toBe('Roadmap copy');
    expect(out.plan.lanes).toEqual([{ext: 'l10', name: 'Doing'}]);
    expect(out.plan.labels).toEqual([{ext: 't5', name: 'Bug', color: '#FF0000'}]);
    expect(out.plan.cards.map(c => [c.ext, c.parent])).toEqual([
      ['c100', null],
      ['c101', 'c100'],
    ]);
    const first = out.plan.cards[0]!;
    expect(first).toMatchObject({title: '=SUM(A1)', due: '2026-03-04', priority: 'high', labels: ['t5'], people: ['Ana'], done: false});
    expect(first.comments).toEqual([
      {by: 'Ana', at: '2026-01-02T00:00:00.000Z', text: 'hello'},
      {by: 'a Lanefold user', at: '', text: 'x'},
    ]);
    expect(out.people).toEqual(['Ana']);
    expect(JSON.stringify(out.plan)).not.toMatch(/@/);
    expect(out.warnings).toEqual(expect.arrayContaining([{code: 'archived_skipped', count: 2}, {code: 'checklists_skipped', count: 1}]));
    // The edited `files/../../evil` path is dropped.
    expect(out.files).toEqual([{ext: 'c100', path: 'files/Roadmap/1-=SUM(A1)/a.png', type: 'image/png'}]);
    // Every card passes the server's strict check.
    for (const card of out.plan.cards) expect(checkGenCard(card).ok).toBe(true);
  });

  it('an unknown board or a board with no cards is empty', () => {
    const ws = readWorkspace(workspace())!;
    expect(planFromLanefold(ws, 999, 'x')).toEqual({ok: false, error: 'empty'});
  });
});

/* ------------------------------------------------------------- fflate stays in the browser */

describe('fflate is browser only', () => {
  it('no server file imports fflate', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap(n => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
      });
    const root = join(__dirname, '..', 'src');
    const server = [...walk(join(root, 'server')), ...walk(join(root, 'platform')), ...walk(join(root, 'lib'))];
    expect(server.filter(p => /from 'fflate'/.test(readFileSync(p, 'utf8')))).toEqual([]);
  });
});
