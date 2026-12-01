import {describe, expect, it} from 'vitest';

import {assembleJson, csvRecords, exportBoard, joinCsv, type JsonPage} from '../src/app/boards/export-logic';

const page = (cards: JsonPage['cards'], next: string | null): JsonPage => ({
  format: 'lanefold.board.page.v1',
  exportedAt: '2026-12-01T10:00:00.000Z',
  board: {name: 'Roadmap', visibility: 'workspace', archived: false},
  labels: [{name: 'Bug', color: '#ff0000'}],
  lanes: [
    {name: 'To do', archived: false, wipLimit: null},
    {name: 'Done', archived: false, wipLimit: 5},
  ],
  cards,
  next,
});

// DATA-6: the browser assembles the paged export into the one-answer file shape.
describe('board export assembler', () => {
  it('puts each card in its lane, in page order, and counts them', () => {
    const file = assembleJson([page([{lane: 0, title: 'A'}, {lane: 1, title: 'B'}], 'c1'), page([{lane: 0, title: 'C'}], null)]);
    expect(file).toEqual({
      format: 'lanefold.board.v1',
      exportedAt: '2026-12-01T10:00:00.000Z',
      board: {name: 'Roadmap', visibility: 'workspace', archived: false},
      labels: [{name: 'Bug', color: '#ff0000'}],
      lanes: [
        {name: 'To do', archived: false, wipLimit: null, cards: [{title: 'A'}, {title: 'C'}]},
        {name: 'Done', archived: false, wipLimit: 5, cards: [{title: 'B'}]},
      ],
      truncated: false,
      cardCount: 3,
    });
    expect(Object.keys(file)).toEqual(['format', 'exportedAt', 'board', 'labels', 'lanes', 'truncated', 'cardCount']);
  });

  it('refuses a card that names a lane the first page did not list', () => {
    expect(() => assembleJson([page([{lane: 7, title: 'X'}], null)])).toThrow();
  });

  it('joins CSV pages with exactly one BOM and counts records across quoted line breaks', () => {
    const csv = joinCsv(['﻿"lane","title"\r\n"A","x"\r\n', '"B","two\r\nlines"\r\n']);
    expect(csv.startsWith('﻿"lane"')).toBe(true);
    expect(csv.indexOf('﻿', 1)).toBe(-1);
    expect(csvRecords(csv)).toBe(3);
  });

  it('follows next (JSON body) until null, then builds one file', async () => {
    const urls: string[] = [];
    const answers = [page([{lane: 0, title: 'A'}], '0~5~a1'), page([{lane: 1, title: 'B'}], null)];
    const get = async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify(answers[urls.length - 1]), {headers: {'content-disposition': 'attachment; filename="roadmap-2026-12-01.json"'}});
    };
    const seen: number[] = [];
    const out = await exportBoard(9, 'json', get, n => seen.push(n));
    expect(urls).toEqual(['/site-api/boards/9/export.json?cursor=start', '/site-api/boards/9/export.json?cursor=0~5~a1']);
    expect(out.fileName).toBe('roadmap-2026-12-01.json');
    expect(out.count).toBe(2);
    expect(seen).toEqual([1, 2]);
    expect(JSON.parse(await out.blob.text()).cardCount).toBe(2);
  });

  it('follows x-export-next (CSV header) until absent and prepends the BOM', async () => {
    const pages = [
      new Response('"lane","title"\r\n"A","x"\r\n', {headers: {'x-export-next': '1'}}),
      new Response('"B","y"\r\n'),
    ];
    let i = 0;
    const out = await exportBoard(3, 'csv', async () => pages[i++]!);
    expect(i).toBe(2);
    expect(out.count).toBe(2);
    const bytes = new Uint8Array(await out.blob.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('turns an error answer into an ApiError with its code', async () => {
    const get = async () => new Response(JSON.stringify({error: 'export_rate_limited', message: 'Later.'}), {status: 429});
    await expect(exportBoard(1, 'json', get)).rejects.toMatchObject({status: 429, code: 'export_rate_limited'});
  });

  it('stops when the server repeats a cursor', async () => {
    const get = async () => new Response(JSON.stringify(page([], 'same')));
    await expect(exportBoard(1, 'json', async url => (url.endsWith('start') ? get() : get()))).rejects.toThrow();
  });
});
