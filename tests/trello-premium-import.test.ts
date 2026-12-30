import {strToU8, zipSync} from 'fflate';
import {describe, expect, it} from 'vitest';

import {readEntry, readZipIndex} from '../src/app/settings/zip-browser';
import {boardJsonEntry, matchFiles, slugKey, trelloFileRefs, type FileRef} from '../src/lib/import-files';
import {checkCard, checkLanes, IMPORT_LIMITS, parseTrelloExport, slimTrelloExport, warningsWithZip} from '../src/lib/trello-import';
import type {ZipFile} from '../src/lib/zip-read';

// Item 22: a Trello Premium export (thousands of cards, a ZIP of every attachment) imports without a file on the
// wrong card, a list refused for size, or the JSON refused for size.

type Any = Record<string, unknown>;
const zf = (path: string, size = 10): ZipFile => ({path, name: path.slice(path.lastIndexOf('/') + 1), size, compressedSize: size, method: 0, offset: 0});
const hex = (n: number, prefix = 'a') => `${prefix}${n.toString(16).padStart(23, '0')}`;
const CARD_A = hex(1, 'c');
const CARD_B = hex(2, 'c');
const ATT_A = hex(1, 'a');
const ATT_B = hex(2, 'a');

/** Two cards, each with an upload called image.png (different sizes), one link attachment. */
const twoCards = (over: {bytesA?: number; bytesB?: number} = {}) => ({
  name: 'Board',
  lists: [{id: 'l1', name: 'Todo', pos: 1}],
  cards: [
    {
      id: CARD_A,
      idList: 'l1',
      name: 'Fix login',
      idShort: 12,
      shortLink: 'AbCd1234',
      attachments: [
        {id: ATT_A, isUpload: true, name: 'image.png', bytes: over.bytesA ?? 100, url: `https://trello.com/1/cards/${CARD_A}/attachments/${ATT_A}/download/image.png`},
        {id: hex(9, 'a'), isUpload: false, name: 'Spec', url: 'https://example.com/spec'},
      ],
    },
    {
      id: CARD_B,
      idList: 'l1',
      name: 'Café menu',
      idShort: 13,
      shortLink: 'EfGh5678',
      attachments: [{id: ATT_B, isUpload: true, name: 'image.png', bytes: over.bytesB ?? 200, url: `https://trello.com/1/cards/${CARD_B}/attachments/${ATT_B}/download/image.png`}],
    },
  ],
});
const refsOf = (json: Any): FileRef[] => trelloFileRefs(json, new Set([CARD_A, CARD_B]));
const pairs = (r: ReturnType<typeof matchFiles>) => r.matched.map(m => [m.file.path, m.ext, m.how]);

describe('Trello Premium: matching files to cards', () => {
  it('refs carry the attachment id, size and the card folder names; link attachments stay links', () => {
    const refs = refsOf(twoCards());
    expect(refs).toHaveLength(2);
    expect(refs[0]).toMatchObject({ext: CARD_A, attId: ATT_A, bytes: 100, card: {shortLink: 'AbCd1234', idShort: 12, name: 'Fix login'}});
    expect(refs.some(r => r.url === 'https://example.com/spec')).toBe(false);
  });

  it('a trello.com/attachments address counts as an upload even without isUpload', () => {
    const json = {cards: [{id: CARD_A, attachments: [{id: ATT_A, name: 'a.pdf', url: `https://trello.com/1/cards/${CARD_A}/attachments/${ATT_A}/download/a.pdf`}, {name: 'x', url: 'https://example.com/a.pdf'}]}]};
    expect(trelloFileRefs(json, new Set([CARD_A])).map(r => r.attId)).toEqual([ATT_A]);
  });

  it('flat names: a unique name matches by name', () => {
    const json = twoCards();
    json.cards[1]!.attachments[0]!.name = 'menu.png';
    json.cards[1]!.attachments[0]!.url = `https://trello.com/1/cards/${CARD_B}/attachments/${ATT_B}/download/menu.png`;
    const r = matchFiles([zf('image.png', 999), zf('menu.png', 999)], refsOf(json), 1e9);
    expect(pairs(r)).toEqual([
      ['image.png', CARD_A, 'name'],
      ['menu.png', CARD_B, 'name'],
    ]);
    expect(r.by).toMatchObject({name: 2, id: 0});
  });

  it.each([
    ['<attId>/name', (id: string) => `${id}/image.png`],
    ['<attId>-name', (id: string) => `attachments/${id}-image.png`],
    ['<attId>_name', (id: string) => `attachments/${id}_image.png`],
    ['<cardId>/<attId>/name', (id: string) => `Board/${id === ATT_A ? CARD_A : CARD_B}/${id}/image.png`],
  ])('two cards with image.png: matched by attachment id (%s)', (_, path) => {
    const r = matchFiles([zf(path(ATT_B), 5), zf(path(ATT_A), 5)], refsOf(twoCards()), 1e9);
    expect(pairs(r)).toEqual([
      [path(ATT_B), CARD_B, 'id'],
      [path(ATT_A), CARD_A, 'id'],
    ]);
  });

  it.each([
    ['<cardId>/name', (c: 'A' | 'B') => `${c === 'A' ? CARD_A : CARD_B}/image.png`],
    ['<shortLink>/name', (c: 'A' | 'B') => `Board/${c === 'A' ? 'AbCd1234' : 'EfGh5678'}/image.png`],
    ['<idShort>-<slug>/name', (c: 'A' | 'B') => (c === 'A' ? 'board/12-fix-login/image.png' : 'board/13-cafe-menu/image.png')],
    ['<card name>/name', (c: 'A' | 'B') => (c === 'A' ? 'Fix login/image.png' : 'Café menu/IMAGE.PNG')],
  ])('two cards with image.png: matched by card folder (%s)', (_, path) => {
    const r = matchFiles([zf(path('A'), 5), zf(path('B'), 5)], refsOf(twoCards()), 1e9);
    expect(pairs(r)).toEqual([
      [path('A'), CARD_A, 'folder'],
      [path('B'), CARD_B, 'folder'],
    ]);
  });

  it('two cards with image.png, flat, sizes differ: matched by name and size', () => {
    const r = matchFiles([zf('image.png', 200), zf('x/image.png', 100)], refsOf(twoCards()), 1e9);
    expect(pairs(r)).toEqual([
      ['image.png', CARD_B, 'size'],
      ['x/image.png', CARD_A, 'size'],
    ]);
  });

  it('two cards with image.png and nothing to tell them apart: both skipped, named in words', () => {
    const r = matchFiles([zf('image.png', 100), zf('x/image.png', 100)], refsOf(twoCards({bytesA: 100, bytesB: 100})), 1e9);
    expect(r.matched).toEqual([]);
    expect(r.skipped).toEqual([
      {path: 'image.png', reason: 'ambiguous'},
      {path: 'x/image.png', reason: 'ambiguous'},
    ]);
    expect(r.ambiguous).toEqual([{name: 'image.png', files: 2}]);
  });

  it('same name, a size matching neither card: skipped, never guessed', () => {
    const r = matchFiles([zf('image.png', 777)], refsOf(twoCards()), 1e9);
    expect(r.matched).toEqual([]);
    expect(r.skipped).toEqual([{path: 'image.png', reason: 'ambiguous'}]);
  });

  it('a size match is not trusted while another card has the name with an unknown size', () => {
    const json = twoCards();
    delete (json.cards[1]!.attachments[0] as Any).bytes;
    const r = matchFiles([zf('image.png', 100)], refsOf(json), 1e9);
    expect(r.matched).toEqual([]);
    expect(r.ambiguous).toEqual([{name: 'image.png', files: 1}]);
  });

  it('one file per attachment: a second copy of a name is not attached to the same attachment', () => {
    const json = twoCards();
    json.cards.pop();
    const r = matchFiles([zf('a/image.png', 100), zf('b/image.png', 100)], trelloFileRefs(json, new Set([CARD_A])), 1e9);
    expect(r.matched).toHaveLength(0);
    expect(r.skipped.map(s => s.reason)).toEqual(['ambiguous', 'ambiguous']);
  });

  it('a file claimed by id leaves the other image.png to its own card by elimination', () => {
    const r = matchFiles([zf(`${ATT_A}/image.png`, 1), zf('image.png', 1)], refsOf(twoCards()), 1e9);
    expect(pairs(r)).toEqual([
      [`${ATT_A}/image.png`, CARD_A, 'id'],
      ['image.png', CARD_B, 'name'],
    ]);
  });

  it('a board folder named like a card does not pull files to that card', () => {
    const json = twoCards();
    json.cards[1]!.name = 'Board';
    const r = matchFiles([zf('Board/12-fix-login/image.png', 1)], refsOf(json), 1e9);
    expect(pairs(r)).toEqual([['Board/12-fix-login/image.png', CARD_A, 'folder']]);
  });

  it('too big files are counted; the summary counts each way', () => {
    const r = matchFiles([zf(`${ATT_A}/image.png`, 50), zf(`${ATT_B}/image.png`, 5000)], refsOf(twoCards()), 1000);
    expect(r.matched.map(m => m.ext)).toEqual([CARD_A]);
    expect(r.skipped).toEqual([{path: `${ATT_B}/image.png`, reason: 'too_large'}]);
    expect(r.by).toEqual({path: 0, id: 1, folder: 0, size: 0, name: 0});
  });

  it('slugs fold case, accents and punctuation', () => {
    expect(slugKey('Café menu!')).toBe('cafe-menu');
    expect(slugKey('12-Fix  login')).toBe('12-fix-login');
    expect(slugKey('🙂')).toBe('');
  });

  it('5,000 cards and 5,000 files (mixed layouts, a shared name on every card) match in well under 200 ms', () => {
    const cards: Any[] = [];
    const files: ZipFile[] = [];
    for (let i = 0; i < 5000; i++) {
      const id = hex(i, 'c');
      const att = hex(i, 'a');
      cards.push({id, idList: `l${i % 10}`, name: `Card ${i}`, idShort: i + 1, shortLink: `s${i}`, pos: i, attachments: [{id: att, isUpload: true, name: 'image.png', bytes: 1000 + i, url: `https://trello.com/1/cards/${id}/attachments/${att}/download/image.png`}]});
      const layout = i % 4;
      files.push(zf(layout === 0 ? `${att}/image.png` : layout === 1 ? `${id}/image.png` : layout === 2 ? `board/${i + 1}-card-${i}/image.png` : `flat-${i % 7}/image.png`, 1000 + i));
    }
    const json = {name: 'Big', lists: Array.from({length: 10}, (_, i) => ({id: `l${i}`, name: `L${i}`, pos: i})), cards};
    const parsed = parseTrelloExport(json);
    if (!parsed.ok) throw new Error('parse');
    const refs = trelloFileRefs(json, new Set(parsed.plan.cards.map(c => c.ext)));
    const started = performance.now();
    const r = matchFiles(files, refs, 1e9);
    const ms = performance.now() - started;
    console.log(`[item 22] match 5,000 files to 5,000 cards: ${ms.toFixed(0)} ms (id ${r.by.id}, folder ${r.by.folder}, size ${r.by.size}, name ${r.by.name})`);
    expect(r.matched).toHaveLength(5000);
    expect(r.matched.every(m => m.file.size === 1000 + Number.parseInt(m.ext.slice(1), 16))).toBe(true);
    expect(r.by).toEqual({path: 0, id: 1250, folder: 2500, size: 1250, name: 0});
    expect(ms).toBeLessThan(200);
  });
});

describe('Trello Premium: big lists are split', () => {
  const list = (n: number, lists = [{id: 'l1', name: 'Backlog', pos: 1}]) => ({
    name: 'B',
    lists,
    cards: Array.from({length: n}, (_, i) => ({id: `c${i}`, idList: 'l1', name: `Card ${i}`, pos: i})),
  });

  it('1,200 cards in one list: three lanes of 500, 500, 200, card order kept, said in the summary', () => {
    const r = parseTrelloExport(list(1200));
    if (!r.ok) throw new Error('parse');
    expect(r.plan.lanes.map(l => l.name)).toEqual(['Backlog', 'Backlog (2)', 'Backlog (3)']);
    expect(r.plan.cards.map(c => c.title)).toEqual(Array.from({length: 1200}, (_, i) => `Card ${i}`));
    const counts = r.plan.lanes.map(l => r.plan.cards.filter(c => c.lane === l.ext).length);
    expect(counts).toEqual([500, 500, 200]);
    expect(r.plan.cards[499]!.lane).toBe('l1');
    expect(r.plan.cards[500]!.lane).toBe(r.plan.lanes[1]!.ext);
    expect(r.splits).toEqual([{name: 'Backlog', cards: 1200, parts: 3}]);
    expect(r.summary.maxLaneCards).toBe(500);
    expect(r.warnings).toEqual([]);
    // What the server re-checks: every lane ext is valid and unique, every card passes.
    expect(checkLanes(r.plan.lanes).ok).toBe(true);
    expect(r.plan.cards.every(c => checkCard(c).ok)).toBe(true);
  });

  it('a list of exactly 500 is not split', () => {
    const r = parseTrelloExport(list(500));
    if (!r.ok) throw new Error('parse');
    expect(r.plan.lanes).toHaveLength(1);
    expect(r.splits).toEqual([]);
  });

  it('splits count toward the 50-lane cap: what does not fit is left out with a clear warning', () => {
    // The big list is the last of 49: 48 lists, then 2 of its 3 parts fit.
    const lists = Array.from({length: 49}, (_, i) => ({id: `l${i + 2}`, name: `L${i + 2}`, pos: i + 1}));
    lists[48] = {id: 'l1', name: 'Backlog', pos: 99};
    const r = parseTrelloExport(list(1200, lists));
    if (!r.ok) throw new Error('parse');
    expect(r.plan.lanes).toHaveLength(IMPORT_LIMITS.lanes);
    expect(r.plan.lanes.slice(-2).map(l => l.name)).toEqual(['Backlog', 'Backlog (2)']);
    expect(r.plan.cards).toHaveLength(1000);
    const w = Object.fromEntries(r.warnings.map(x => [x.code, x.count]));
    expect(w).toEqual({lanes_over_limit: 1, split_lanes_over_limit: 200});
    expect(r.splits).toEqual([{name: 'Backlog', cards: 1200, parts: 3}]);
  });

  it('a long list name keeps room for its " (n)"', () => {
    const r = parseTrelloExport(list(501, [{id: 'l1', name: 'x'.repeat(200), pos: 1}]));
    if (!r.ok) throw new Error('parse');
    expect(r.plan.lanes[1]!.name.length).toBeLessThanOrEqual(IMPORT_LIMITS.name);
    expect(r.plan.lanes[1]!.name.endsWith(' (2)')).toBe(true);
  });
});

describe('Trello Premium: big JSON', () => {
  it('takes JSON up to 200 MB', () => {
    expect(IMPORT_LIMITS.fileBytes).toBe(200 * 1024 * 1024);
  });

  it('slims a parsed export to what the import reads, and parses the same', () => {
    const big = {
      name: 'B',
      lists: [{id: 'l1', name: 'Todo', pos: 1, closed: false, extra: 'x'.repeat(1000)}],
      labels: [{id: 'b1', name: 'Bug', color: 'red', idBoard: 'x'}],
      checklists: [{id: 'k', idCard: 'c1', name: 'Steps', pos: 1, checkItems: [{name: 'One', state: 'complete', pos: 1}]}],
      members: [{id: 'm', fullName: 'Someone'}],
      pluginData: [{value: 'x'.repeat(10_000)}],
      actions: [
        {type: 'commentCard', date: '2026-01-02T00:00:00Z', data: {text: 'Hi', card: {id: 'c1', name: 'n'}, board: {id: 'b'}}, memberCreator: {fullName: 'Ann', avatarUrl: 'x'}},
        ...Array.from({length: 1000}, () => ({type: 'updateCard', data: {old: {desc: 'x'.repeat(100)}}})),
      ],
      cards: [{id: 'c1', idList: 'l1', name: 'Card', desc: 'D', pos: 1, idShort: 3, shortLink: 'abc', badges: {x: 1}, attachments: [{id: ATT_A, name: 'a.png', isUpload: true, bytes: 5, url: 'https://trello.com/a.png', previews: [{url: 'x'}]}]}],
    };
    const slim = slimTrelloExport(big) as Any;
    expect(Object.keys(slim).sort()).toEqual(['actions', 'cards', 'checklists', 'labels', 'lists', 'name']);
    expect(slim.actions).toHaveLength(1);
    expect(JSON.stringify(slim).length).toBeLessThan(JSON.stringify(big).length / 50);
    expect(parseTrelloExport(slim)).toEqual(parseTrelloExport(big));
    expect(trelloFileRefs(slim, new Set(['c1']))).toEqual(trelloFileRefs(big, new Set(['c1'])));
    expect(slimTrelloExport('nope')).toBe('nope');
  });

  it('finds the board JSON inside a Premium ZIP and reads it', async () => {
    const board = JSON.stringify(twoCards());
    const zip = zipSync({'board.json': strToU8(board), [`attachments/${ATT_A}/image.png`]: strToU8('png'), [`attachments/${ATT_B}/notes.json`]: strToU8('{}')});
    const read = await readZipIndex(new File([zip as Uint8Array<ArrayBuffer>], 'export.zip'));
    if (!read.ok) throw new Error(read.refused);
    const found = boardJsonEntry(read.index.files, IMPORT_LIMITS.fileBytes);
    if ('error' in found) throw new Error(found.error);
    expect(found.entry.path).toBe('board.json');
    const text = await (await readEntry(read.index.file, found.entry, 'application/json')).text();
    expect(JSON.parse(text)).toEqual(JSON.parse(board));
  });

  it('a ZIP with no JSON, two top-level JSONs, or a JSON past the cap is refused', () => {
    expect(boardJsonEntry([zf('a.png')], 100)).toEqual({error: 'none'});
    expect(boardJsonEntry([zf('a.json'), zf('b.json')], 100)).toEqual({error: 'many'});
    expect(boardJsonEntry([zf('x/a.json'), zf('y/b.json')], 100)).toEqual({error: 'many'});
    expect(boardJsonEntry([zf('board.json', 201)], 200)).toEqual({error: 'too_big'});
    expect(boardJsonEntry([zf('in/folder/board.json')], 100)).toEqual({entry: zf('in/folder/board.json')});
  });
});

describe('Import screen words with a ZIP', () => {
  it('the summary counts Trello-hosted files apart from the other links', () => {
    const r = parseTrelloExport(twoCards());
    if (!r.ok) throw new Error('parse failed');
    expect(r.summary).toMatchObject({links: 3, uploads: 2});
  });

  it('"not copied" without a ZIP; with one, only the unmatched uploads stay links, and none means no warning', () => {
    const w = [{code: 'uploads_not_copied' as const, count: 3}, {code: 'members_not_imported' as const, count: 1}];
    expect(warningsWithZip(w, null)).toEqual(w);
    expect(warningsWithZip(w, 2)).toEqual([{code: 'uploads_not_in_zip', count: 1}, w[1]]);
    expect(warningsWithZip(w, 3)).toEqual([w[1]]);
    expect(warningsWithZip(w, 5)).toEqual([w[1]]);
  });
});
